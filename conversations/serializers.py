from rest_framework import serializers
from .models import Conversation
from accounts.models import User
from messaging.models import Message

class UserSerializer(serializers.ModelSerializer):
    has_public_key = serializers.SerializerMethodField()
    class Meta:
        model = User
        fields = ["id", "phone_number", "username", "display_name", "has_public_key"]
    def get_has_public_key(self, obj):
        return hasattr(obj, "public_key_record")

class ConversationSerializer(serializers.ModelSerializer):
    partner = serializers.SerializerMethodField()
    unread_count = serializers.SerializerMethodField()
    class Meta:
        model = Conversation
        fields = ["id", "partner", "updated_at", "unread_count"]
    def get_partner(self, obj):
        user = next((u for u in obj.participants.all() if u.id != self.context["request"].user.id), None)
        return UserSerializer(user).data if user else None
    def get_unread_count(self, obj):
        user = self.context["request"].user
        return Message.objects.filter(conversation=obj).exclude(sender=user).exclude(read_receipts__user=user).count()
