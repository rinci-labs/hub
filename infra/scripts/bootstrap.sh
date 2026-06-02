#!/usr/bin/env bash
# Run once to bootstrap the cluster for GitOps CD.
# Requirements: kubectl, kubeseal, gh CLI, openssl
set -euo pipefail

NAMESPACE=hub
REPO=kita-studio/hub

echo "==> Installing Sealed Secrets controller..."
kubectl apply -f https://github.com/bitnami-labs/sealed-secrets/releases/latest/download/controller.yaml
kubectl rollout status deployment/sealed-secrets-controller -n kube-system --timeout=120s

echo "==> Fetching Sealed Secrets cert..."
kubeseal --fetch-cert --controller-namespace kube-system \
  > infra/kubernetes/hub/sealed-secrets-cert.pem

echo "==> Creating api-secret in cluster..."
# Prompt for values
read -rp "SERVICE_KEY (leave blank to generate): " SERVICE_KEY
SERVICE_KEY=${SERVICE_KEY:-$(openssl rand -hex 32)}

read -rp "DATABASE_URL (postgres://rinci_hub:pass@postgres.mail.svc.cluster.local:5432/rinci_hub): " DATABASE_URL
read -rsp "DRAGONFLY_PASSWORD: " DRAGONFLY_PASSWORD; echo
read -rsp "SMTP_DEFAULT_PASS: " SMTP_DEFAULT_PASS; echo
read -rp "SMTP_DEFAULT_FROM [hello@mail.rin.ci]: " SMTP_DEFAULT_FROM
SMTP_DEFAULT_FROM=${SMTP_DEFAULT_FROM:-hello@mail.rin.ci}
read -rsp "RESEND_API_KEY (optional, press Enter to skip): " RESEND_API_KEY; echo

REDIS_URL="redis://:${DRAGONFLY_PASSWORD}@dragonfly.mail.svc.cluster.local:6379"

# Create raw secret then seal it
kubectl create secret generic api-secret -n $NAMESPACE \
  --from-literal=SERVICE_KEY="${SERVICE_KEY}" \
  --from-literal=REDIS_URL="${REDIS_URL}" \
  --from-literal=DATABASE_URL="${DATABASE_URL}" \
  --from-literal=SMTP_DEFAULT_PASS="${SMTP_DEFAULT_PASS}" \
  --from-literal=SMTP_DEFAULT_FROM="${SMTP_DEFAULT_FROM}" \
  --from-literal=RESEND_API_KEY="${RESEND_API_KEY}" \
  --dry-run=client -o yaml \
  | kubeseal --cert infra/kubernetes/hub/sealed-secrets-cert.pem \
      --format yaml \
  > infra/kubernetes/hub/api-sealed-secret.yaml

echo "==> Applying sealed secret..."
kubectl apply -f infra/kubernetes/hub/api-sealed-secret.yaml

echo "==> Encoding kubeconfig for GitHub Actions..."
KUBECONFIG_B64=$(cat ~/.kube/config | base64 -w 0)

echo "==> Setting GitHub Actions secrets..."
gh secret set KUBECONFIG --body "${KUBECONFIG_B64}" --repo "${REPO}"

echo ""
echo "Done. Commit infra/kubernetes/hub/api-sealed-secret.yaml and push."
echo "First deploy: push any change to apps/api/ on main branch."
