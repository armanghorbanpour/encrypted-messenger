from django.urls import path
from . import views
urlpatterns = [
    path("users/", views.contacts_list, name="contacts-list"),
    path("contacts/", views.contacts_list, name="contacts"),
    path("contacts/search/", views.contacts_search, name="contacts-search"),
    path("contacts/<int:user_id>/", views.contact_detail, name="contact-detail"),
    path("conversations/", views.conversations_list_create, name="conversations"),
    path("groups/", views.create_group, name="create-group"),
    path("conversations/<int:conversation_id>/group/", views.group_detail, name="group-detail"),
    path("conversations/<int:conversation_id>/members/", views.group_members, name="group-members"),
    path("conversations/<int:conversation_id>/leave/", views.leave_group, name="leave-group"),
    path("users/blocked/", views.blocked_users_list, name="blocked-users"),
    path("users/<int:user_id>/block/", views.block_user, name="block-user"),
    path("users/<int:user_id>/unblock/", views.unblock_user, name="unblock-user"),
]
