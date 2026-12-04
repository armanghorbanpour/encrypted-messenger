from django.contrib import admin
from .models import Message, MessageRead

admin.site.register(Message)
admin.site.register(MessageRead)
