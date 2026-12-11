#!/usr/bin/env bash
set -euo pipefail

# ─────────────────────────────────────────────────────────────────────────────
# Uptime Detective — Install Script
# Installs and configures the application for bare-metal / LXC deployment
# Requires: root privileges (Node.js 24 is installed automatically if missing)
# ─────────────────────────────────────────────────────────────────────────────

APP_NAME="uptime-detective"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="${APP_DIR}/data"
CONFIG_DIR="/etc/${APP_NAME}"
SERVICE_USER="${APP_NAME}"
SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Colours for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Colour

info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*" >&2; }

# ─────────────────────────────────────────────────────────────────────────────
# Pre-checks
# ─────────────────────────────────────────────────────────────────────────────

if [[ $EUID -ne 0 ]]; then
    error "This script must be run as root (or with sudo)."
    exit 1
fi

# ─────────────────────────────────────────────────────────────────────────────
# Install system dependencies
# ─────────────────────────────────────────────────────────────────────────────

info "Checking system dependencies..."

if command -v apt-get &>/dev/null; then
    PKG_MANAGER="apt"
    REQUIRED_PKGS=(curl ca-certificates build-essential python3 openssl git)

    MISSING_PKGS=()
    for pkg in "${REQUIRED_PKGS[@]}"; do
        if ! dpkg -s "$pkg" &>/dev/null; then
            MISSING_PKGS+=("$pkg")
        fi
    done

    if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
        info "Installing missing packages: ${MISSING_PKGS[*]}"
        apt-get update -qq
        apt-get install -y "${MISSING_PKGS[@]}"
    fi

elif command -v dnf &>/dev/null; then
    PKG_MANAGER="dnf"
    REQUIRED_PKGS=(curl ca-certificates gcc gcc-c++ make python3 openssl git)

    MISSING_PKGS=()
    for pkg in "${REQUIRED_PKGS[@]}"; do
        if ! rpm -q "$pkg" &>/dev/null; then
            MISSING_PKGS+=("$pkg")
        fi
    done

    if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
        info "Installing missing packages: ${MISSING_PKGS[*]}"
        dnf install -y "${MISSING_PKGS[@]}"
    fi

elif command -v yum &>/dev/null; then
    PKG_MANAGER="yum"
    REQUIRED_PKGS=(curl ca-certificates gcc gcc-c++ make python3 openssl git)

    MISSING_PKGS=()
    for pkg in "${REQUIRED_PKGS[@]}"; do
        if ! rpm -q "$pkg" &>/dev/null; then
            MISSING_PKGS+=("$pkg")
        fi
    done

    if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
        info "Installing missing packages: ${MISSING_PKGS[*]}"
        yum install -y "${MISSING_PKGS[@]}"
    fi

else
    error "Unsupported package manager. Install these manually: curl, build tools (gcc/g++/make), python3, openssl, git"
    exit 1
fi

info "System dependencies OK."

# Pull as the invoking user so Git can access their checkout and credentials.
info "Updating source checkout..."
if [[ -n "${SUDO_USER:-}" && "$SUDO_USER" != root ]]; then
    sudo -u "$SUDO_USER" -H -- git -C "$SCRIPT_DIR" pull --ff-only
else
    git -C "$SCRIPT_DIR" pull --ff-only
fi

# ─────────────────────────────────────────────────────────────────────────────
# Install Node.js
# ─────────────────────────────────────────────────────────────────────────────

REQUIRED_NODE_MAJOR=24

if ! command -v node &>/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt "$REQUIRED_NODE_MAJOR" ]]; then
    info "Installing Node.js ${REQUIRED_NODE_MAJOR}.x..."
    if [[ "$PKG_MANAGER" == "apt" ]]; then
        curl -fsSL "https://deb.nodesource.com/setup_${REQUIRED_NODE_MAJOR}.x" | bash -
        apt-get install -y nodejs
    elif [[ "$PKG_MANAGER" == "dnf" ]]; then
        curl -fsSL "https://rpm.nodesource.com/setup_${REQUIRED_NODE_MAJOR}.x" | bash -
        dnf install -y nodejs
    elif [[ "$PKG_MANAGER" == "yum" ]]; then
        curl -fsSL "https://rpm.nodesource.com/setup_${REQUIRED_NODE_MAJOR}.x" | bash -
        yum install -y nodejs
    fi
fi

NODE_MAJOR=$(node -v | cut -d. -f1 | tr -d 'v')
if [[ "$NODE_MAJOR" -lt "$REQUIRED_NODE_MAJOR" ]]; then
    error "Node.js ${REQUIRED_NODE_MAJOR}+ is required. Found: $(node -v)"
    exit 1
fi

if ! command -v npm &>/dev/null; then
    error "npm is not installed."
    exit 1
fi

info "Node.js $(node -v) OK."

# ─────────────────────────────────────────────────────────────────────────────
# Create system user
# ─────────────────────────────────────────────────────────────────────────────

if ! id "$SERVICE_USER" &>/dev/null; then
    info "Creating system user '${SERVICE_USER}'..."
    useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

# ─────────────────────────────────────────────────────────────────────────────
# Install application
# ─────────────────────────────────────────────────────────────────────────────

info "Installing to ${APP_DIR}..."
mkdir -p "$APP_DIR"

# Install dependencies and build
info "Installing dependencies..."
cd "$SCRIPT_DIR"
npm ci

info "Building application..."
npm run build

# Copy built artefacts to install directory
info "Copying built files..."
mkdir -p "$APP_DIR"/{shared,server,client}

cp -f "$SCRIPT_DIR/package.json" "$APP_DIR/"
cp -f "$SCRIPT_DIR/package-lock.json" "$APP_DIR/" 2>/dev/null || true

cp -f "$SCRIPT_DIR/shared/package.json" "$APP_DIR/shared/"
cp -rf "$SCRIPT_DIR/shared/dist" "$APP_DIR/shared/"

cp -f "$SCRIPT_DIR/server/package.json" "$APP_DIR/server/"
cp -rf "$SCRIPT_DIR/server/dist" "$APP_DIR/server/"

cp -rf "$SCRIPT_DIR/client/dist" "$APP_DIR/client/"

# Install production dependencies in the install directory (preserves workspace hoisting)
info "Installing production dependencies..."
cd "$APP_DIR"
npm ci --omit=dev

# ─────────────────────────────────────────────────────────────────────────────
# Data directory
# ─────────────────────────────────────────────────────────────────────────────

info "Setting up data directory..."
mkdir -p "$DATA_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"

# ─────────────────────────────────────────────────────────────────────────────
# Configuration
# ─────────────────────────────────────────────────────────────────────────────

info "Setting up configuration..."
mkdir -p "$CONFIG_DIR"

if [[ ! -f "${CONFIG_DIR}/env" ]]; then
    JWT_SECRET=$(openssl rand -base64 32)
    cat > "${CONFIG_DIR}/env" <<EOF
# Uptime Detective configuration
# See .env.example for all available options

PORT=3300
HOST=127.0.0.1
DB_PATH=${DATA_DIR}/${APP_NAME}.db
JWT_SECRET=${JWT_SECRET}
SESSION_EXPIRY=7d
ALLOW_PRIVATE_IPS=true

# Optional: SMTP for email notifications
# SMTP_HOST=
# SMTP_PORT=587
# SMTP_USER=
# SMTP_PASS=
# SMTP_FROM=
EOF
    chmod 600 "${CONFIG_DIR}/env"
    chown root:${SERVICE_USER} "${CONFIG_DIR}/env"
    info "Generated config at ${CONFIG_DIR}/env (edit as needed)."
else
    warn "Config file ${CONFIG_DIR}/env already exists — skipping."
fi

# ─────────────────────────────────────────────────────────────────────────────
# Systemd service
# ─────────────────────────────────────────────────────────────────────────────

info "Installing systemd service..."
cp "$SCRIPT_DIR/uptime-detective.service" "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable "$APP_NAME"

# ─────────────────────────────────────────────────────────────────────────────
# Set ownership
# ─────────────────────────────────────────────────────────────────────────────

chown -R root:root "$APP_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR"

info "Restarting systemd service..."
systemctl restart "$APP_NAME"

# ─────────────────────────────────────────────────────────────────────────────
# Done
# ─────────────────────────────────────────────────────────────────────────────

info ""
info "════════════════════════════════════════════════════════════"
info " Uptime Detective installed successfully!"
info "════════════════════════════════════════════════════════════"
info ""
info " Config:   ${CONFIG_DIR}/env"
info " Data:     ${DATA_DIR}/"
info " Service:  ${APP_NAME}.service"
info ""
info " Commands:"
info "   systemctl status ${APP_NAME}    # Check status"
info "   journalctl -u ${APP_NAME} -f    # Follow logs"
info ""
info " The app will be available at http://<your-ip>:3300"
info ""
