# Private pilot on one Linux VM

This is an operator procedure for a disposable AWS EC2 host. It assumes an existing VM and incurs the host's normal charges. It does not provision cloud resources. Keep the application behind SSH for a small trusted group.

## Prepare a dedicated host

- Use a patched Linux VM with Docker Engine, Compose v2, Bash, OpenSSL and Node.js 24. Check support for Docker API 1.47, CPU quotas, memory limits and PID controls. Run the stack under a dedicated account with access to the local Docker daemon. Such access is effectively host administration.
- Allow inbound SSH only from authorized addresses. Keep all application ports closed in the security group. Give each operator their own SSH key. Keep the VM free of unrelated secrets, sensitive workloads and cloud instance privileges.
- On your workstation, export a reviewed revision to the VM. Set the login target to your own account and DNS name. The commands assume a new directory.

```bash
read -r -p 'SSH target (user@host) ' PEER_HOST
ssh "$PEER_HOST" 'mkdir -m 700 peerrun'
git archive HEAD | ssh "$PEER_HOST" 'tar -x -C peerrun'
ssh "$PEER_HOST"
```

## Verify, then start

Run the following on the VM in the extracted directory. Use a clean environment with no real model credentials. The proof run needs free local ports.

```bash
cd peerrun
docker version
docker compose version
docker info
bash verify.sh
```

Only proceed after the proof exits successfully. Create one signing secret for both replicas and preserve it through restarts. Do this once on a fresh installation. Rotating the key invalidates existing invitations and sessions.

```bash
umask 077
test -e .env || printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:3100/ >/dev/null
```

Confirm the ingress is bound exclusively to loopback. PostgreSQL, Redis and the executor must stay private. Avoid printing expanded Compose configuration or sharing environment files. This demo uses local database defaults. Use a fresh host and synthetic interview problems only.

## Connect two participants

On each authorized workstation, open a separate SSH tunnel and leave it running. Each participant needs an authorized SSH forwarding account. Restrict the account to forwarding to the loopback application endpoint and grant no Docker administration privileges to participants.

```bash
read -r -p 'SSH target (user@host) ' PEER_HOST
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3100:127.0.0.1:3100 "$PEER_HOST"
```

Open [PeerRun](http://127.0.0.1:3100) using that exact origin. Create a room and send the candidate or viewer link through a private channel. Separate browser profiles prevent participants from replacing each other's room cookie. Test collaborative edits, a board stroke, a reconnect and a normal code run. The optional model integration should remain disabled unless everyone agrees to transmit code to that provider.

## Operate and stop

```bash
docker compose ps
docker compose logs --tail=60 ws1 ws2 executor
docker ps -a --filter label=peerrun.sandbox=v1
docker system df
docker compose down
```

Investigate stale sandbox containers individually. Preserve named volumes if any state must survive a restart. Expired rooms are cleaned up by the application and Redis results are temporary. Stop the VM or retire it through the authorized cloud lifecycle process when the pilot ends. Closing the tunnel alone leaves the VM running.
