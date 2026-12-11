from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from accounts.models import User
from .models import Conversation, Contact, Block
from .serializers import UserSerializer, ConversationSerializer

def ensure_legacy_usernames():
    # Accounts created before usernames were introduced receive a stable, unique handle.
    for old_user in User.objects.filter(username__isnull=True).only("pk").iterator():
        base = f"member{old_user.pk}"
        candidate = base
        suffix = 1
        while User.objects.filter(username=candidate).exclude(pk=old_user.pk).exists():
            candidate = f"{base}_{suffix}"
            suffix += 1
        User.objects.filter(pk=old_user.pk, username__isnull=True).update(username=candidate)

def notify_group_users(group, user_ids, action, affected_user_id=None):
    """Send a lightweight realtime refresh notice to group participants."""
    channel_layer = get_channel_layer()
    if not channel_layer:
        return
    notice = {
        "type": "group_changed",
        "conversation_id": group.pk,
        "action": action,
        "created_by_id": group.created_by_id,
    }
    if affected_user_id is not None:
        notice["user_id"] = affected_user_id
    for user_id in set(user_ids):
        async_to_sync(channel_layer.group_send)(
            f"user_{user_id}",
            {"type": "notification.message", "notification": notice},
        )


def blocked_user_ids(user):
    ids = set(Block.objects.filter(Q(blocker=user) | Q(blocked=user)).values_list("blocker_id", flat=True))
    ids |= set(Block.objects.filter(Q(blocker=user) | Q(blocked=user)).values_list("blocked_id", flat=True))
    return ids

@api_view(["GET"])
@permission_classes([IsAuthenticated])
def contacts_list(request):
    ensure_legacy_usernames()
    # Preserve visibility of chats created before the contacts feature was added.
    old_conversations = Conversation.objects.filter(participants=request.user, is_group=False).prefetch_related("participants")
    for conversation in old_conversations:
        partner = conversation.participants.exclude(pk=request.user.pk).first()
        if partner and not Block.objects.filter(
            Q(blocker=request.user, blocked=partner) | Q(blocker=partner, blocked=request.user)
        ).exists():
            Contact.objects.get_or_create(owner=request.user, contact=partner)
            Contact.objects.get_or_create(owner=partner, contact=request.user)
    contacts = User.objects.filter(saved_by__owner=request.user, saved_by__is_active=True, is_active=True).exclude(id__in=blocked_user_ids(request.user)).order_by("display_name")
    return Response(UserSerializer(contacts, many=True).data)

@api_view(["GET"])
@permission_classes([IsAuthenticated])
def contacts_search(request):
    ensure_legacy_usernames()
    query = (request.query_params.get("q") or "").strip()
    if len(query) < 3:
        return Response({"detail": "Enter at least 3 characters."}, status=400)
    normalized = query.lstrip("@")
    users = User.objects.filter(is_active=True).filter(
        Q(phone_number__iexact=query) | Q(username__iexact=normalized)
    ).exclude(id=request.user.id).exclude(id__in=blocked_user_ids(request.user))[:10]
    saved_ids = set(Contact.objects.filter(owner=request.user, is_active=True).values_list("contact_id", flat=True))
    results = UserSerializer(users, many=True).data
    for item in results:
        item["is_contact"] = item["id"] in saved_ids
    return Response(results)

@api_view(["POST", "DELETE"])
@permission_classes([IsAuthenticated])
def contact_detail(request, user_id):
    person = get_object_or_404(User, pk=user_id, is_active=True)
    if person == request.user:
        return Response({"detail": "You cannot add yourself."}, status=400)
    if Block.objects.filter(Q(blocker=request.user, blocked=person) | Q(blocker=person, blocked=request.user)).exists():
        return Response({"detail": "This contact is unavailable because one of you has blocked the other."}, status=403)
    if request.method == "POST":
        Contact.objects.update_or_create(owner=request.user, contact=person, defaults={"is_active": True})
        Contact.objects.update_or_create(owner=person, contact=request.user, defaults={"is_active": True})
        return Response({"status": "added"})
    Contact.objects.filter(Q(owner=request.user, contact=person) | Q(owner=person, contact=request.user)).update(is_active=False)
    return Response({"status": "removed"})

@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def conversations_list_create(request):
    if request.method == "GET":
        conversations = Conversation.objects.filter(participants=request.user).prefetch_related("participants")
        return Response(ConversationSerializer(conversations, many=True, context={"request": request}).data)
    partner_id = request.data.get("user_id")
    partner = User.objects.filter(id=partner_id, is_active=True).first()
    if not partner or partner == request.user:
        return Response({"detail": "Invalid user."}, status=400)
    if not Contact.objects.filter(owner=request.user, contact=partner, is_active=True).exists():
        return Response({"detail": "Add this person to your contacts before starting a conversation."}, status=403)
    if Block.objects.filter(blocker=request.user, blocked=partner).exists() or Block.objects.filter(blocker=partner, blocked=request.user).exists():
        return Response({"detail": "Conversation unavailable."}, status=403)
    existing = Conversation.objects.filter(is_group=False, participants=request.user).filter(participants=partner).distinct()
    for conv in existing:
        if conv.participants.count() == 2:
            return Response(ConversationSerializer(conv, context={"request": request}).data)
    conv = Conversation.objects.create()
    conv.participants.add(request.user, partner)
    return Response(ConversationSerializer(conv, context={"request": request}).data, status=status.HTTP_201_CREATED)

@api_view(["POST"])
@permission_classes([IsAuthenticated])
def block_user(request, user_id):
    partner = User.objects.filter(pk=user_id).first()
    if not partner or partner == request.user:
        return Response({"detail": "Invalid user."}, status=400)
    Block.objects.get_or_create(blocker=request.user, blocked=partner)
    Contact.objects.filter(Q(owner=request.user, contact=partner) | Q(owner=partner, contact=request.user)).update(is_active=False)
    return Response({"status": "blocked"})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def blocked_users_list(request):
    blocked_ids = Block.objects.filter(blocker=request.user).values_list("blocked_id", flat=True)
    users = User.objects.filter(pk__in=blocked_ids, is_active=True).order_by("display_name")
    return Response(UserSerializer(users, many=True).data)

@api_view(["DELETE"])
@permission_classes([IsAuthenticated])
def unblock_user(request, user_id):
    Block.objects.filter(blocker=request.user, blocked_id=user_id).delete()
    return Response({"status": "unblocked"})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def create_group(request):
    title = (request.data.get("title") or "").strip()
    member_ids = request.data.get("member_ids") or []
    if not title or len(title) > 80:
        return Response({"detail": "Group name is required (maximum 80 characters)."}, status=400)
    if not isinstance(member_ids, list) or not member_ids:
        return Response({"detail": "Select at least one contact."}, status=400)
    contacts = User.objects.filter(pk__in=member_ids, is_active=True)
    if contacts.count() != len(set(member_ids)):
        return Response({"detail": "One or more selected users are invalid."}, status=400)
    if not set(contacts.values_list("id", flat=True)).issubset(set(Contact.objects.filter(owner=request.user, is_active=True).values_list("contact_id", flat=True))):
        return Response({"detail": "You can only add users from your contacts."}, status=403)
    from encryption.models import PublicKey
    if PublicKey.objects.filter(user__in=contacts).count() != contacts.count():
        return Response({"detail": "Every group member must set up their encryption vault first."}, status=400)
    group = Conversation.objects.create(is_group=True, title=title, created_by=request.user)
    group.participants.add(request.user, *contacts)
    notify_group_users(group, contacts.values_list("id", flat=True), "created")
    return Response(ConversationSerializer(group, context={"request": request}).data, status=201)

@api_view(["GET", "PATCH", "DELETE"])
@permission_classes([IsAuthenticated])
def group_detail(request, conversation_id):
    group = get_object_or_404(Conversation, pk=conversation_id, is_group=True, participants=request.user)
    if request.method == "GET":
        return Response(ConversationSerializer(group, context={"request": request}).data)
    if group.created_by_id != request.user.id:
        return Response({"detail": "Only the group manager can change group settings or delete the group."}, status=403)
    if request.method == "DELETE":
        member_ids = list(group.participants.values_list("id", flat=True))
        notify_group_users(group, member_ids, "deleted")
        group.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    title = request.data.get("title", group.title)
    slow = request.data.get("slow_mode_seconds", group.slow_mode_seconds)
    try:
        slow = int(slow)
    except (TypeError, ValueError):
        return Response({"detail": "Invalid Slow Mode value."}, status=400)
    if slow not in (0, 5, 10, 30):
        return Response({"detail": "Slow Mode must be Off, 5, 10, or 30 seconds."}, status=400)
    title = str(title).strip()
    if not title or len(title) > 80:
        return Response({"detail": "Group name is required (maximum 80 characters)."}, status=400)
    group.title = title
    group.slow_mode_seconds = slow
    group.save(update_fields=["title", "slow_mode_seconds", "updated_at"])
    notify_group_users(group, group.participants.values_list("id", flat=True), "updated")
    return Response(ConversationSerializer(group, context={"request": request}).data)

@api_view(["POST", "DELETE"])
@permission_classes([IsAuthenticated])
def group_members(request, conversation_id):
    group = get_object_or_404(Conversation, pk=conversation_id, is_group=True, participants=request.user)
    if request.method == "POST":
        if group.created_by_id != request.user.id:
            return Response({"detail": "Only the group manager can add members."}, status=403)
        user_id = request.data.get("user_id")
        person = User.objects.filter(pk=user_id, is_active=True).first()
        if not person or person.id == request.user.id:
            return Response({"detail": "Invalid user."}, status=400)
        if not Contact.objects.filter(owner=request.user, contact=person, is_active=True).exists():
            return Response({"detail": "You can only add users from your contacts."}, status=403)
        from encryption.models import PublicKey
        if not PublicKey.objects.filter(user=person).exists():
            return Response({"detail": "This user has not set up an encryption vault."}, status=400)
        group.participants.add(person)
        notify_group_users(group, group.participants.values_list("id", flat=True), "member_added")
        return Response(ConversationSerializer(group, context={"request": request}).data)
    user_id = request.data.get("user_id") or request.query_params.get("user_id")
    if group.created_by_id != request.user.id:
        return Response({"detail": "Only the group manager can remove members."}, status=403)
    person = User.objects.filter(pk=user_id).first()
    if not person or person.id == group.created_by_id:
        return Response({"detail": "The manager cannot be removed."}, status=400)
    if not group.participants.filter(pk=person.pk).exists():
        return Response({"detail": "This user is not a member of the group."}, status=404)
    group.participants.remove(person)
    notify_group_users(group, list(group.participants.values_list("id", flat=True)) + [person.id], "member_removed", person.id)
    return Response({"status": "removed"})

@api_view(["POST"])
@permission_classes([IsAuthenticated])
def leave_group(request, conversation_id):
    group = get_object_or_404(Conversation, pk=conversation_id, is_group=True, participants=request.user)
    if group.created_by_id == request.user.id:
        return Response({"detail": "The group manager cannot leave this group."}, status=400)
    group.participants.remove(request.user)
    notify_group_users(group, list(group.participants.values_list("id", flat=True)) + [request.user.id], "member_left", request.user.id)
    return Response({"status": "left"})
