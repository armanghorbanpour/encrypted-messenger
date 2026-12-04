import re
from django import forms
from django.contrib.auth.forms import AuthenticationForm
from .models import User

class RegisterForm(forms.ModelForm):
    username = forms.CharField(max_length=30, min_length=3)
    password = forms.CharField(widget=forms.PasswordInput, min_length=8)
    class Meta:
        model = User
        fields = ["phone_number", "username", "display_name", "password"]

    def clean_phone_number(self):
        value = self.cleaned_data["phone_number"].strip()
        if not value or len(value) > 20:
            raise forms.ValidationError("Enter a valid phone number.")
        if User.objects.filter(phone_number=value).exists():
            raise forms.ValidationError("This phone number is already registered.")
        return value

    def clean_username(self):
        value = self.cleaned_data["username"].strip().lstrip("@").lower()
        if not re.fullmatch(r"[a-z0-9_]{3,30}", value):
            raise forms.ValidationError("Use 3–30 letters, numbers, or underscores.")
        if User.objects.filter(username__iexact=value).exists():
            raise forms.ValidationError("This username is already taken.")
        return value

    def save(self, commit=True):
        user = super().save(commit=False)
        user.set_password(self.cleaned_data["password"])
        if commit:
            user.save()
        return user

class PhoneLoginForm(AuthenticationForm):
    username = forms.CharField(label="Phone number")
