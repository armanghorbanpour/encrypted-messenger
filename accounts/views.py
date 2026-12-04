from django.contrib import messages
from django.contrib.auth import login, logout
from django.shortcuts import render, redirect
from django.views.decorators.http import require_POST
from .forms import RegisterForm, PhoneLoginForm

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
