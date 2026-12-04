from django.urls import path
from . import views
urlpatterns = [
    path("keys/me/", views.my_public_key, name="my-public-key"),
    path("keys/users/<int:user_id>/", views.user_public_key, name="user-public-key"),
]
