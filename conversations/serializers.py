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
    is_admin = serializers.SerializerMethodField()
    members = serializers.SerializerMethodField()
    created_by_id = serializers.IntegerField(read_only=True, allow_null=True)
    class Meta:
        model = Conversation
        fields = ["id", "partner", "updated_at", "unread_count", "is_group", "title", "created_by_id", "slow_mode_seconds", "is_admin", "members"]
    def get_partner(self, obj):
        if obj.is_group:
            return None
        user = next((u for u in obj.participants.all() if u.id != self.context["request"].user.id), None)
        return UserSerializer(user).data if user else None
    def get_unread_count(self, obj):
        user = self.context["request"].user
        return Message.objects.filter(conversation=obj).exclude(sender=user).exclude(read_receipts__user=user).count()
    def get_is_admin(self, obj):
        return bool(obj.is_group and obj.created_by_id == self.context["request"].user.id)
    def get_members(self, obj):
        if not obj.is_group:
            return []
        return UserSerializer(obj.participants.all(), many=True).data
