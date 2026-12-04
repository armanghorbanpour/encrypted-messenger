from django.conf import settings
from django.db import models
from conversations.models import Conversation

class Message(models.Model):
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="messages")
    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="sent_messages")
    ciphertext = models.TextField()
    nonce = models.CharField(max_length=128)
    salt = models.CharField(max_length=128)
    crypto_version = models.CharField(max_length=100, default="ECDH-P256/HKDF-SHA256/AES-256-GCM-v1")
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ["created_at"]

class MessageRead(models.Model):
    message = models.ForeignKey(Message, on_delete=models.CASCADE, related_name="read_receipts")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="message_reads")
    read_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        constraints = [models.UniqueConstraint(fields=["message", "user"], name="unique_message_read")]
