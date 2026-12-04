from django.conf import settings
from django.db import models

class PublicKey(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="public_key_record")
    public_key = models.TextField()
    fingerprint = models.CharField(max_length=128)
    algorithm = models.CharField(max_length=40, default="ECDH-P256")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Public key for {self.user_id}"
