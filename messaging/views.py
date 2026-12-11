import json
from datetime import timedelta
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from conversations.models import Conversation, Contact, Block, GroupSlowModeState
from .models import Message, MessageRead
from .serializers import MessageSerializer
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer


def accessible_conversation(user, conversation_id):
    return get_object_or_404(Conversation, pk=conversation_id, participants=user)

@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def messages_list_create(request, conversation_id):
    conversation = accessible_conversation(request.user, conversation_id)
    if not conversation.is_group:
        partner = conversation.participants.exclude(id=request.user.id).first()
        if not partner:
            return Response({"detail": "Invalid conversation."}, status=400)
        if Block.objects.filter(Q(blocker=partner, blocked=request.user) | Q(blocker=request.user, blocked=partner)).exists():
            return Response({"detail": "Messaging is unavailable."}, status=403)
        if not Contact.objects.filter(owner=request.user, contact=partner, is_active=True).exists():
            return Response({"detail": "This person is no longer in your contacts."}, status=403)
    if request.method == "GET":
        qs = conversation.messages.select_related("sender").all()[:300]
        return Response(MessageSerializer(qs, many=True).data)

    required = ["ciphertext", "nonce", "salt", "crypto_version"]
    if any(not request.data.get(k) for k in required):
        return Response({"detail": "Encrypted message fields are required."}, status=400)
    ciphertext = request.data["ciphertext"]
    if not isinstance(ciphertext, str) or len(ciphertext) > 200000:
        return Response({"detail": "Message is too large."}, status=400)
    if conversation.is_group and request.data.get("crypto_version") != "GROUP-ECDH-P256/HKDF-SHA256/AES-256-GCM-v1":
        return Response({"detail": "Group messages must use per-member encryption."}, status=400)
    if not conversation.is_group and request.data.get("crypto_version") != "ECDH-P256/HKDF-SHA256/AES-256-GCM-v1":
        return Response({"detail": "Unsupported encryption format."}, status=400)

    retry_after = 0
    with transaction.atomic():
        # Locking the conversation serializes simultaneous submissions while each member
        # retains an independent cooldown record.
        locked = Conversation.objects.select_for_update().get(pk=conversation.pk)
        if not locked.participants.filter(pk=request.user.pk).exists():
            return Response({"detail": "You are no longer a member of this conversation."}, status=403)
        if locked.is_group:
            try:
                envelopes = json.loads(ciphertext)
                member_ids = set(locked.participants.values_list("id", flat=True))
                if not isinstance(envelopes, dict) or set(envelopes.keys()) != {str(i) for i in member_ids}:
                    raise ValueError
            except (ValueError, TypeError, json.JSONDecodeError):
                return Response({"detail": "The encrypted message does not contain an envelope for every current group member."}, status=400)
        if locked.is_group and locked.slow_mode_seconds:
            state, _ = GroupSlowModeState.objects.get_or_create(conversation=locked, user=request.user)
            state = GroupSlowModeState.objects.select_for_update().get(pk=state.pk)
            if state.last_sent_at:
                allowed_at = state.last_sent_at + timedelta(seconds=locked.slow_mode_seconds)
                remaining = (allowed_at - timezone.now()).total_seconds()
                if remaining > 0:
                    retry_after = max(1, int(remaining + 0.999))
        if retry_after:
            return Response({"detail": f"Slow Mode is enabled. Try again in {retry_after} seconds.", "retry_after": retry_after, "slow_mode_seconds": locked.slow_mode_seconds}, status=429)
        msg = Message.objects.create(
            conversation=locked, sender=request.user,
            ciphertext=ciphertext, nonce=request.data["nonce"],
            salt=request.data["salt"], crypto_version=request.data["crypto_version"]
        )
        if locked.is_group and locked.slow_mode_seconds:
            GroupSlowModeState.objects.update_or_create(
                conversation=locked, user=request.user, defaults={"last_sent_at": msg.created_at}
            )
        locked.save(update_fields=["updated_at"])
        recipient_ids = list(locked.participants.exclude(id=request.user.id).values_list("id", flat=True))

    data = MessageSerializer(msg).data
    channel_layer = get_channel_layer()
    async_to_sync(channel_layer.group_send)(f"chat_{conversation.id}", {"type": "chat.message", "message": data})
    for recipient_id in recipient_ids:
        async_to_sync(channel_layer.group_send)(
            f"user_{recipient_id}",
            {"type": "notification.message", "notification": {
                "conversation_id": conversation.id,
                "sender_id": request.user.id,
                "sender_name": request.user.display_name,
            }},
        )
    return Response(data, status=status.HTTP_201_CREATED)

@api_view(["POST"])
@permission_classes([IsAuthenticated])
def mark_conversation_read(request, conversation_id):
    conversation = accessible_conversation(request.user, conversation_id)
    unread = Message.objects.filter(conversation=conversation).exclude(sender=request.user).exclude(
        read_receipts__user=request.user
    )
    MessageRead.objects.bulk_create(
        [MessageRead(message_id=message_id, user=request.user)
         for message_id in unread.values_list("id", flat=True)],
        ignore_conflicts=True,
    )
    return Response({"status": "read"})
