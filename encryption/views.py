from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from .models import PublicKey
from .serializers import PublicKeySerializer

@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def my_public_key(request):
    if request.method == "GET":
        obj = PublicKey.objects.filter(user=request.user).first()
        if not obj:
            return Response({"detail": "No public key registered."}, status=404)
        return Response(PublicKeySerializer(obj).data)
    public_key = request.data.get("public_key", "")
    fingerprint = request.data.get("fingerprint", "")
    if not public_key or len(public_key) > 5000 or not fingerprint or len(fingerprint) > 128:
        return Response({"detail": "Invalid key data."}, status=400)
    obj, _ = PublicKey.objects.update_or_create(
        user=request.user,
        defaults={"public_key": public_key, "fingerprint": fingerprint, "algorithm": "ECDH-P256"},
    )
    return Response(PublicKeySerializer(obj).data, status=status.HTTP_201_CREATED)

@api_view(["GET"])
@permission_classes([IsAuthenticated])
def user_public_key(request, user_id):
    from accounts.models import User
    user = User.objects.filter(pk=user_id, is_active=True).first()
    if not user:
        return Response({"detail": "User not found."}, status=404)
    obj = PublicKey.objects.filter(user=user).first()
    if not obj:
        return Response({"detail": "User has not set up encryption yet."}, status=404)
    return Response(PublicKeySerializer(obj).data)
