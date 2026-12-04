from django.shortcuts import get_object_or_404
from django.db.models import Q
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from conversations.models import Conversation, Contact, Block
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
    required = ["ciphertext", "nonce", "salt"]
    if any(not request.data.get(k) for k in required):
        return Response({"detail": "Encrypted message fields are required."}, status=400)
    if len(request.data["ciphertext"]) > 20000:
        return Response({"detail": "Message is too large."}, status=400)
    msg = Message.objects.create(
        conversation=conversation, sender=request.user,
        ciphertext=request.data["ciphertext"], nonce=request.data["nonce"],
        salt=request.data["salt"], crypto_version=request.data.get("crypto_version", "v1")
    )
    conversation.save(update_fields=["updated_at"])
    data = MessageSerializer(msg).data
    channel_layer = get_channel_layer()
    async_to_sync(channel_layer.group_send)(f"chat_{conversation.id}", {"type": "chat.message", "message": data})
    async_to_sync(channel_layer.group_send)(
        f"user_{partner.id}",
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
