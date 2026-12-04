from django.urls import path
from . import views
urlpatterns = [
    path("conversations/<int:conversation_id>/messages/", views.messages_list_create, name="messages"),
    path("conversations/<int:conversation_id>/read/", views.mark_conversation_read, name="mark-conversation-read"),
]
