from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from .models import User

@admin.register(User)
class CustomUserAdmin(UserAdmin):
    model = User
    ordering = ("phone_number",)
    list_display = ("phone_number", "username", "display_name", "is_staff", "is_active")
    fieldsets = (
        (None, {"fields": ("phone_number", "username", "password")}),
        ("Personal info", {"fields": ("display_name",)}),
        ("Permissions", {"fields": ("is_active", "is_staff", "is_superuser", "groups", "user_permissions")}),
        ("Important dates", {"fields": ("last_login", "date_joined")}),
    )
    add_fieldsets = ((None, {"classes": ("wide",), "fields": ("phone_number", "username", "display_name", "password1", "password2")}),)
    search_fields = ("phone_number", "username", "display_name")
