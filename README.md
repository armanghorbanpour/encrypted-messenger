<div align="center">

# 🔐 Encrypted Messenger

**A real-time messaging application with client-side end-to-end encryption.**

Messages are encrypted in the browser before they are sent to the server. The server stores encrypted message data rather than plaintext conversations.

<br>

[![Python](https://img.shields.io/badge/Python-3.x-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Django](https://img.shields.io/badge/Django-5.2-092E20?logo=django&logoColor=white)](https://www.djangoproject.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![DRF](https://img.shields.io/badge/Django%20REST%20Framework-API-A30000?logo=django&logoColor=white)](https://www.django-rest-framework.org/)
[![Django Channels](https://img.shields.io/badge/Django%20Channels-WebSockets-2E6F9E)](https://channels.readthedocs.io/)
[![HTML5](https://img.shields.io/badge/HTML5-E34F26?logo=html5&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/HTML)
[![CSS3](https://img.shields.io/badge/CSS3-1572B6?logo=css3&logoColor=white)](https://developer.mozilla.org/en-US/docs/Web/CSS)
[![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
[![Bootstrap](https://img.shields.io/badge/Bootstrap-5.3-7952B3?logo=bootstrap&logoColor=white)](https://getbootstrap.com/)
[![Web Crypto API](https://img.shields.io/badge/Web%20Crypto%20API-Client--side%20Cryptography-6B7280)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API)

</div>

---

## Overview

Encrypted Messenger is a web-based messaging project built with Django and modern browser cryptography. It supports real-time conversations while keeping message encryption and decryption on the users' devices.

The application uses **ECDH key agreement**, **HKDF key derivation**, and **AES-GCM authenticated encryption**. Each user's private key is protected locally in the browser with a passphrase; the server manages public keys and encrypted message payloads.

## Features

- **End-to-end encrypted messaging** — messages are encrypted in the browser before being submitted to the server and decrypted by the recipient's browser.
- **Real-time conversations** — live message delivery using Django Channels and WebSockets.
- **Account authentication** — sign-in using a phone number and account password.
- **Editable profile** — users can change their unique public username and display name; the internal numeric user ID remains stable, so existing contacts, groups, and conversations are preserved.
- **Settings navigation** — a central Settings page separates Profile, Privacy, Security, Notifications, and Appearance sections, with blocked-user management under Privacy.
- **Contact discovery** — find users by username or phone number.
- **Contact management** — add users directly to your contacts and manage your contact list.
- **Unread message indicators** — unread counts are displayed to help identify conversations with new messages.
- **Block and unblock users** — manage blocked users through the privacy settings.
- **Group conversations** — create encrypted groups, invite contacts, and manage group membership.
- **Group administration** — group creators can rename groups, add or remove members, configure Slow Mode, and permanently delete their groups.
- **Leave groups** — members can leave a group at any time; group creators can delete the group instead.
- **Per-member Slow Mode** — choose Off, 5, 10, or 30 seconds between messages. Each member has an independent cooldown in each group.
- **Live group updates** — group invitations and membership changes are reflected for connected users without requiring a page refresh.
- **Browser-based key storage** — the private key is stored in IndexedDB in encrypted form and protected by a separate vault passphrase.
- **Public-key management** — public keys and key fingerprints are registered with the application.
- **Responsive interface** — a Bootstrap-based interface for everyday desktop and mobile-sized screens.

## How encryption works

The cryptographic workflow is performed on the client side using the browser's Web Crypto API.

1. A user creates an elliptic-curve key pair using **ECDH with the P-256 curve**.
2. The private key is protected locally using a passphrase, **PBKDF2-SHA-256**, and **AES-GCM**, then stored in the browser's IndexedDB.
3. The corresponding public key is registered with the server.
4. Before sending a message, the sender's browser derives a shared secret using ECDH and the recipient's public key.
5. **HKDF-SHA-256** derives an encryption key from the shared secret.
6. The message is encrypted with **AES-256-GCM**. The encrypted payload, nonce, salt, and cryptographic version metadata are sent to the server.
7. The recipient's browser derives the corresponding key and decrypts the message locally.

For group conversations, the sender's browser encrypts the message separately for each current group member using that member's public key. The server distributes and stores the encrypted recipient payloads; it does not receive the group's plaintext message. Members added later can decrypt messages sent after they joined, while removed members are excluded from subsequent message deliveries.

The server handles authentication, conversation membership, public-key exchange, message delivery, and storage of encrypted message data.

> **Important security note:** This is an educational project and should not be considered a security-audited messenger or a replacement for established secure communication tools. Its current key-management design does not implement a Signal-style Double Ratchet or forward secrecy. Protect your vault passphrase and use HTTPS when deploying the application.

## Group conversations

Encrypted Messenger supports real-time group conversations alongside individual chats.

- **Create a group** — create a group and invite users from your contacts who have registered a public encryption key.
- **Manage members** — the group creator acts as the group manager and can add or remove members.
- **Group details** — the manager can rename the group and configure its messaging settings.
- **Slow Mode** — the manager can select **Off**, **5 seconds**, **10 seconds**, or **30 seconds**. When enabled, each member can send one message per configured interval.
- **Independent cooldowns** — Slow Mode is enforced by the server for each `(group, user)` pair. One member's activity does not affect another member's ability to send a message, and cooldowns in different groups are independent.
- **Live updates** — connected members receive group and membership updates without having to refresh the page.
- **Leave or delete** — members can leave a group. Only the group creator can permanently delete it.

Group messages use the same client-side ECDH P-256, HKDF-SHA-256, and AES-256-GCM cryptographic workflow. Each message is encrypted separately for the current members' public keys before it is sent to the server. A newly added member can decrypt messages sent after joining, but not earlier messages. Members removed from a group are not included in subsequent message encryption and delivery.

## Technology stack

| Layer | Technologies |
|---|---|
| Backend | Python, Django |
| API | Django REST Framework |
| Real-time communication | Django Channels, Daphne, WebSockets |
| Database | PostgreSQL |
| Frontend | HTML5, CSS3, JavaScript, Bootstrap 5 |
| Cryptography | Web Crypto API, ECDH P-256, HKDF-SHA-256, AES-256-GCM |
| Local key storage | IndexedDB, PBKDF2-SHA-256 |

## Project structure

```text
encrypted-messenger/
├── accounts/        # User accounts and authentication
├── config/          # Django project configuration
├── conversations/   # Conversations, contacts, and blocking
├── encryption/      # Public-key registration and key-related APIs
├── messaging/       # Encrypted messages and read receipts
├── static/          # Frontend assets (CSS and JavaScript)
├── templates/       # Django HTML templates
├── .env.example     # Example environment configuration
├── manage.py
└── requirements.txt
```

## Getting started

### Prerequisites

Make sure the following are installed:

- Python 3.10 or newer
- PostgreSQL
- Git

### 1. Clone the repository

```bash
git clone https://github.com/armanghorbanpour/encrypted-messenger.git
cd encrypted-messenger
```

### 2. Create and activate a virtual environment

**Windows (PowerShell):**

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

**Linux / macOS:**

```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 3. Install dependencies

```bash
python -m pip install --upgrade pip
pip install -r requirements.txt
```

### 4. Configure environment variables

Create a `.env` file in the project root by copying `.env.example`:

**Windows (PowerShell):**

```powershell
Copy-Item .env.example .env
```

**Linux / macOS:**

```bash
cp .env.example .env
```

Edit `.env` and set your Django secret key and PostgreSQL connection details:

```dotenv
SECRET_KEY=replace-with-a-long-random-secret
DEBUG=True
ALLOWED_HOSTS=127.0.0.1,localhost

DB_NAME=encrypted_messenger
DB_USER=postgres
DB_PASSWORD=your_postgres_password
DB_HOST=127.0.0.1
DB_PORT=5432
```

Create a PostgreSQL database named `encrypted_messenger` (or use another name and update `DB_NAME` accordingly).

**Do not commit your `.env` file or real credentials to version control.**

### 5. Apply database migrations

```bash
python manage.py migrate
```

### 6. Create an administrator account (optional)

```bash
python manage.py createsuperuser
```

### 7. Start the development server

```bash
python manage.py runserver
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/) in your browser.

> The project uses Django Channels' in-memory channel layer in its current configuration. This is suitable for local development and single-process testing, but it is not a shared channel layer for multi-process or multi-instance deployments.

## Usage

1. Register or sign in with your account.
2. Set up your encryption vault and create your local key pair.
3. Find another user by their username or phone number and add them to your contacts.
4. Open an individual conversation and start exchanging encrypted messages, or create a group from your contacts.
5. In a group, use the group settings to manage members and configure Slow Mode. Members can leave the group, while its creator can permanently delete it.
6. Open Settings to edit your username or display name, or go to Privacy to review and unblock users you have blocked.

For end-to-end encryption to work, both participants need to complete their encryption setup and have a registered public key.

## License

No license file is currently included in this repository. Unless a license is added, the project is provided without an explicit open-source license.

