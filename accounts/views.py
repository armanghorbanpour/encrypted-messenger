from django.contrib import messages
from django.contrib.auth import login, logout
from django.shortcuts import render, redirect
from django.views.decorators.http import require_POST
from django.db.models import Q
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
import re
from conversations.models import Contact, Conversation
from .forms import RegisterForm, PhoneLoginForm
from .models import User

def register_view(request):
    if request.user.is_authenticated:
        return redirect("chat")
    form = RegisterForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        user = form.save()
        login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        return redirect("chat")
    return render(request, "auth/register.html", {"form": form})

def login_view(request):
    if request.user.is_authenticated:
        return redirect("chat")
    form = PhoneLoginForm(request, data=request.POST or None)
    if request.method == "POST" and form.is_valid():
        login(request, form.get_user())
        return redirect("chat")
    return render(request, "auth/login.html", {"form": form})

@require_POST
def logout_view(request):
    logout(request)
    return redirect("login")


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
def profile_view(request):
    user = request.user
    if request.method == "GET":
        return Response({"id": user.pk, "username": user.username or "", "display_name": user.display_name, "phone_number": user.phone_number})

    username = str(request.data.get("username", user.username or "")).strip().lstrip("@").lower()
    display_name = str(request.data.get("display_name", user.display_name)).strip()
    errors = {}
    if not re.fullmatch(r"[a-z0-9_]{3,30}", username):
        errors["username"] = "Use 3–30 lowercase letters, numbers, or underscores."
    elif User.objects.filter(username__iexact=username).exclude(pk=user.pk).exists():
        errors["username"] = "This username is already taken."
    if not display_name or len(display_name) > 80:
        errors["display_name"] = "Display name must contain 1–80 characters."
    if errors:
        return Response(errors, status=status.HTTP_400_BAD_REQUEST)

    changed = username != (user.username or "") or display_name != user.display_name
    user.username = username
    user.display_name = display_name
    user.save(update_fields=["username", "display_name"])

    # Notify users who already share a contact relationship or conversation.
    if changed:
        related_ids = set(Contact.objects.filter(Q(owner=user) | Q(contact=user)).values_list("owner_id", flat=True))
        related_ids |= set(Contact.objects.filter(Q(owner=user) | Q(contact=user)).values_list("contact_id", flat=True))
        conversations = Conversation.objects.filter(participants=user).prefetch_related("participants")
        for conversation in conversations:
            related_ids.update(conversation.participants.exclude(pk=user.pk).values_list("pk", flat=True))
        related_ids.discard(user.pk)
        channel_layer = get_channel_layer()
        if channel_layer:
            notice = {"type": "profile_changed", "user_id": user.pk}
            for recipient_id in related_ids:
                async_to_sync(channel_layer.group_send)(f"user_{recipient_id}", {"type": "notification.message", "notification": notice})

    return Response({"id": user.pk, "username": user.username, "display_name": user.display_name, "phone_number": user.phone_number})
