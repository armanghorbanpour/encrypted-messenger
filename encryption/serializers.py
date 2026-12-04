from rest_framework import serializers
from .models import PublicKey

class PublicKeySerializer(serializers.ModelSerializer):
    phone_number = serializers.CharField(source="user.phone_number", read_only=True)
    display_name = serializers.CharField(source="user.display_name", read_only=True)
    class Meta:
        model = PublicKey
        fields = ["public_key", "fingerprint", "algorithm", "phone_number", "display_name", "updated_at"]
