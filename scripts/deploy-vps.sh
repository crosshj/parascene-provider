#!/usr/bin/env bash
# Deploy this provider beside the Parascene site containers.
# Uses the same host lock as the site deploy (/tmp/parascene-docker.lock)
# and does not prune images.
set -euo pipefail

PROVIDER_HOST="${PROVIDER_HOST:-provider.parascene.com}"
HOST_PORT="${HOST_PORT:-3010}"
CONTAINER_NAME="${CONTAINER_NAME:-parascene-provider}"
IMAGE_TAG="${IMAGE_TAG:-parascene-provider:vps}"
APP_HOME_NAME="${APP_HOME_NAME:-parascene-provider}"

run_as_root() {
	if [[ "$EUID" -eq 0 ]]; then
		"$@"
	else
		sudo -n "$@"
	fi
}

write_env_file() {
	local dest="$1"
	umask 077
	if [[ -n "${ENV_FILE:-}" ]]; then
		cp "$ENV_FILE" "$dest"
	elif [[ -f .env ]]; then
		cp .env "$dest"
	else
		: "${PARASCENE_API_KEY:?PARASCENE_API_KEY is required when no .env file is present}"
		printf '%s\n' \
			"PARASCENE_API_KEY=${PARASCENE_API_KEY}" \
			"OPENAI_API_KEY=${OPENAI_API_KEY:-}" \
			"FLUX_API_KEY=${FLUX_API_KEY:-}" \
			"RETRO_DIFFUSION_API_KEY=${RETRO_DIFFUSION_API_KEY:-}" \
			"PIXEL_LAB_API_KEY=${PIXEL_LAB_API_KEY:-}" \
			"OPENROUTER_API_KEY=${OPENROUTER_API_KEY:-}" \
			"REPLICATE_API_TOKEN=${REPLICATE_API_TOKEN:-}" \
			"FAL_KEY=${FAL_KEY:-}" \
			> "$dest"
	fi
	chmod 600 "$dest"
}

install_nginx() {
	local app_dir="$1"
	local source_path="$app_dir/infra/nginx/provider.conf"
	local rendered_path="$app_dir/infra/nginx/parascene-provider.conf"
	local site_name="parascene-provider"
	local available_path="/etc/nginx/sites-available/${site_name}"
	local enabled_path="/etc/nginx/sites-enabled/${site_name}"
	local backup_path
	local previous_backup=""

	if ! run_as_root openssl x509 \
		-in /etc/letsencrypt/live/parascene.com/fullchain.pem \
		-noout -checkhost "$PROVIDER_HOST" >/dev/null 2>&1; then
		echo "The existing certificate does not cover ${PROVIDER_HOST}." >&2
		echo "The container is up on 127.0.0.1:${HOST_PORT}. Nginx was not changed." >&2
		return 1
	fi

	sed \
		-e "s/__SERVER_NAME__/${PROVIDER_HOST}/g" \
		-e "s/__HOST_PORT__/${HOST_PORT}/g" \
		"$source_path" > "$rendered_path"

	backup_path="$(mktemp /tmp/parascene-provider-nginx.XXXXXX)"
	run_as_root cp --preserve=mode,ownership,timestamps "$rendered_path" "$backup_path"
	if [[ -f "$available_path" ]]; then
		previous_backup="$(mktemp /tmp/parascene-provider-nginx-previous.XXXXXX)"
		run_as_root cp --preserve=mode,ownership,timestamps "$available_path" "$previous_backup"
	fi

	rollback_nginx() {
		echo "Restoring the previous provider Nginx site" >&2
		if [[ -n "$previous_backup" && -f "$previous_backup" ]]; then
			run_as_root install -o root -g root -m 644 "$previous_backup" "$available_path"
			run_as_root ln -sfn "$available_path" "$enabled_path"
		else
			run_as_root rm -f "$enabled_path" "$available_path"
		fi
		run_as_root nginx -t
		run_as_root systemctl reload nginx
	}

	if ! run_as_root install -o root -g root -m 644 "$backup_path" "$available_path"; then
		echo "The deploy user needs non-interactive sudo to install the Nginx site" >&2
		return 1
	fi
	run_as_root ln -sfn "$available_path" "$enabled_path"
	if ! run_as_root nginx -t; then
		rollback_nginx
		return 1
	fi
	if ! run_as_root systemctl reload nginx; then
		rollback_nginx
		return 1
	fi
	rm -f "$backup_path"
	[[ -n "$previous_backup" ]] && run_as_root rm -f "$previous_backup" || true
}

if [[ "${1:-}" != "remote" ]]; then
	ROOT="$(cd "$(dirname "$0")/.." && pwd)"
	cd "$ROOT"
fi

if [[ "${1:-}" == "remote" ]]; then
	PACKAGE_PATH="${2:?Package path is required}"
	APP_DIR="${3:?App directory is required}"
	DEPLOY_ID="$(date -u +%Y%m%d%H%M%S)-$$"
	STAGING_DIR="${APP_DIR}.staging-${DEPLOY_ID}"
	cleanup_staging() {
		rm -rf -- "$STAGING_DIR"
	}
	trap cleanup_staging EXIT

	install -d -m 755 "$STAGING_DIR"
	tar -xzf "$PACKAGE_PATH" -C "$STAGING_DIR"
	rm -f "$PACKAGE_PATH"

	echo "Waiting for the shared VPS docker lock"
	DOCKER_LOCK="/tmp/parascene-docker.lock"
	exec 9>"$DOCKER_LOCK"
	flock 9
	docker build --tag "$IMAGE_TAG" "$STAGING_DIR"

	install -d -m 755 "$APP_DIR"
	find "$APP_DIR" -mindepth 1 -maxdepth 1 ! -name '.env' -exec rm -rf -- {} +
	cp -a "$STAGING_DIR"/. "$APP_DIR"/
	if [[ ! -s "$APP_DIR/.env" ]]; then
		echo "Missing ${APP_DIR}/.env" >&2
		exit 1
	fi

	docker rm --force "$CONTAINER_NAME" >/dev/null 2>&1 || true
	docker run --detach \
		--name "$CONTAINER_NAME" \
		--restart unless-stopped \
		--env-file "$APP_DIR/.env" \
		--volume parascene-agent-predictions:/var/lib/parascene-agent \
		--env PORT=3010 \
		--publish "127.0.0.1:${HOST_PORT}:3010" \
		"$IMAGE_TAG"

	ready=0
	for _ in {1..30}; do
		if curl --fail --silent --output /dev/null "http://127.0.0.1:${HOST_PORT}/healthz"; then
			ready=1
			break
		fi
		sleep 1
	done
	if [[ "$ready" != "1" ]]; then
		docker logs --tail=200 "$CONTAINER_NAME" >&2 || true
		echo "Provider container did not become healthy" >&2
		exit 1
	fi

	install_nginx "$APP_DIR"

	https_ready=0
	for _ in {1..15}; do
		if curl --fail --silent --output /dev/null \
			--resolve "${PROVIDER_HOST}:443:127.0.0.1" \
			"https://${PROVIDER_HOST}/healthz"; then
			https_ready=1
			break
		fi
		sleep 1
	done
	if [[ "$https_ready" != "1" ]]; then
		echo "Container is healthy, but https://${PROVIDER_HOST}/healthz did not answer." >&2
		exit 1
	fi
	echo "Provider is up at https://${PROVIDER_HOST}/api"
	exit 0
fi

: "${VPS_HOST:?VPS_HOST is required}"
: "${VPS_USER:?VPS_USER is required}"
: "${VPS_SSH_KEY:?VPS_SSH_KEY is required}"

SSH_DIR="$(mktemp -d)"
ENV_LOCAL="$(mktemp)"
PACKAGE_DIR="$(mktemp -d)"
PACKAGE_PATH="$PACKAGE_DIR/parascene-provider.tar.gz"
cleanup_local() {
	rm -rf -- "$SSH_DIR" "$ENV_LOCAL" "$PACKAGE_DIR"
}
trap cleanup_local EXIT
install -m 700 -d "$SSH_DIR"
printf '%s\n' "$VPS_SSH_KEY" > "$SSH_DIR/id_ed25519"
chmod 600 "$SSH_DIR/id_ed25519"
ssh-keyscan -H "$VPS_HOST" > "$SSH_DIR/known_hosts"
SSH_OPTS=(-i "$SSH_DIR/id_ed25519" -o UserKnownHostsFile="$SSH_DIR/known_hosts" -o StrictHostKeyChecking=yes)
REMOTE="$VPS_USER@$VPS_HOST"

write_env_file "$ENV_LOCAL"
tar --exclude='.env' \
	--exclude='.env.local' \
	--exclude='.git' \
	--exclude='node_modules' \
	--exclude='.output' \
	--exclude='.vercel' \
	--exclude='.github' \
	-czf "$PACKAGE_PATH" .

REMOTE_PACKAGE="/tmp/parascene-provider.tar.gz"
REMOTE_SCRIPT="/tmp/deploy-parascene-provider.sh"
scp "${SSH_OPTS[@]}" "$PACKAGE_PATH" "$REMOTE:$REMOTE_PACKAGE"
scp "${SSH_OPTS[@]}" "$ENV_LOCAL" "$REMOTE:/tmp/parascene-provider.env"
scp "${SSH_OPTS[@]}" "$0" "$REMOTE:$REMOTE_SCRIPT"
rm -f "$PACKAGE_PATH" "$ENV_LOCAL"

ssh "${SSH_OPTS[@]}" "$REMOTE" "set -euo pipefail; install -d -m 755 \"\$HOME/${APP_HOME_NAME}\"; install -m 600 /tmp/parascene-provider.env \"\$HOME/${APP_HOME_NAME}/.env\"; rm -f /tmp/parascene-provider.env; PROVIDER_HOST=$(printf '%q' "$PROVIDER_HOST") HOST_PORT=$(printf '%q' "$HOST_PORT") CONTAINER_NAME=$(printf '%q' "$CONTAINER_NAME") IMAGE_TAG=$(printf '%q' "$IMAGE_TAG") bash ${REMOTE_SCRIPT} remote ${REMOTE_PACKAGE} \"\$HOME/${APP_HOME_NAME}\"; rm -f ${REMOTE_SCRIPT}"
