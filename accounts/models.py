from django.contrib.auth.models import AbstractUser
from django.db import models

class User(AbstractUser):
    phone_number = models.CharField(max_length=20, unique=True)
    username = models.CharField(max_length=30, unique=True, null=True, blank=True)
    display_name = models.CharField(max_length=80)
    USERNAME_FIELD = "phone_number"
    REQUIRED_FIELDS = ["username", "display_name"]

    def __str__(self):
        return f"{self.display_name} (@{self.username})"
