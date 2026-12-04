from rest_framework import serializers
from .models import Message

class MessageSerializer(serializers.ModelSerializer):
    conversation_id = serializers.IntegerField(read_only=True)
    sender_id = serializers.IntegerField(read_only=True)
    sender_name = serializers.CharField(source="sender.display_name", read_only=True)
    class Meta:
        model = Message
        fields = [
            "id", "conversation_id", "sender_id", "sender_name",
            "ciphertext", "nonce", "salt", "crypto_version", "created_at"
        ]
