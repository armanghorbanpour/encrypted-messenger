from django.contrib import admin
from django.urls import path, include
from conversations.pages import chat_view
from accounts import views as account_views

urlpatterns = [
    path("admin/", admin.site.urls),
    path("", chat_view, name="chat"),
    path("accounts/", include("accounts.urls")),
    path("api/", include("conversations.urls")),
    path("api/", include("messaging.urls")),
    path("api/", include("encryption.urls")),
]
