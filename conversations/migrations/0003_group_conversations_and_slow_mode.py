from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion

class Migration(migrations.Migration):
    dependencies = [
        ("conversations", "0002_contact"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]
    operations = [
        migrations.AddField(model_name="conversation", name="is_group", field=models.BooleanField(default=False)),
        migrations.AddField(model_name="conversation", name="title", field=models.CharField(blank=True, max_length=80)),
        migrations.AddField(model_name="conversation", name="created_by", field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name="created_group_conversations", to=settings.AUTH_USER_MODEL)),
        migrations.AddField(model_name="conversation", name="slow_mode_seconds", field=models.PositiveSmallIntegerField(choices=[(0,"Off"),(5,"5 seconds"),(10,"10 seconds"),(30,"30 seconds")], default=0)),
        migrations.CreateModel(name="GroupSlowModeState", fields=[("id",models.BigAutoField(auto_created=True,primary_key=True,serialize=False,verbose_name="ID")),("last_sent_at",models.DateTimeField(blank=True,null=True)),("conversation",models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,related_name="slow_mode_states",to="conversations.conversation")),("user",models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,related_name="group_slow_mode_states",to=settings.AUTH_USER_MODEL))], options={"constraints":[models.UniqueConstraint(fields=("conversation","user"),name="unique_group_user_slow_mode")]}),
    ]
