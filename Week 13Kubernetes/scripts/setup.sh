#!/bin/bash
set -e

# ═══════════════════════════════════════════════
# Week 13: Kubernetes - Mini Amazon Setup Script
# ═══════════════════════════════════════════════

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

echo -e "${CYAN}╔══════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║   Week 13: Kubernetes - Mini Amazon Setup    ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════╝${NC}"
echo ""

# Check prerequisites
echo -e "${YELLOW}[1/6] Checking prerequisites...${NC}"

if ! command -v kind &> /dev/null; then
    echo -e "${RED}Error: kind is not installed.${NC}"
    echo "Install: brew install kind (macOS) or download from https://kind.sigs.k8s.io/docs/user/quick-start/"
    exit 1
fi
echo -e "  ${GREEN}✓${NC} kind $(kind version | head -1)"

if ! command -v kubectl &> /dev/null; then
    echo -e "${RED}Error: kubectl is not installed.${NC}"
    exit 1
fi
echo -e "  ${GREEN}✓${NC} kubectl $(kubectl version --client --short 2>/dev/null || kubectl version --client)"

if ! command -v docker &> /dev/null; then
    echo -e "${RED}Error: docker is not installed.${NC}"
    exit 1
fi
echo -e "  ${GREEN}✓${NC} docker $(docker --version | cut -d' ' -f3 | tr -d ',')"

echo ""

# Create kind cluster
echo -e "${YELLOW}[2/6] Creating kind cluster 'mini-amazon'...${NC}"
if kind get clusters | grep -q "mini-amazon"; then
    echo -e "  ${YELLOW}⚠ Cluster 'mini-amazon' already exists. Skipping creation.${NC}"
else
    kind create cluster --config kind.yaml --wait 120s
    echo -e "  ${GREEN}✓${NC} Cluster created"
fi

# Check cluster info
echo ""
echo -e "${YELLOW}[3/6] Verifying cluster...${NC}"
kubectl cluster-info --context kind-mini-amazon
echo -e "  ${GREEN}✓${NC} Cluster info"
kubectl get nodes
echo -e "  ${GREEN}✓${NC} Nodes ready"

echo ""

# Build Docker images and load into kind
echo -e "${YELLOW}[4/6] Building Docker images...${NC}"

build_and_load() {
    local name=$1
    local port=$2

    echo -e "  Building ${CYAN}mini-amazon/${name}:latest${NC}..."
    docker build -t mini-amazon/${name}:latest ./app/${name}/ > /dev/null 2>&1
    kind load docker-image mini-amazon/${name}:latest --name mini-amazon
    echo -e "  ${GREEN}✓${NC} ${name} built and loaded"
}

build_and_load "order-service" "3001"
build_and_load "email-service" "3002"
build_and_load "inventory-service" "3003"
build_and_load "analytics-service" "3004"

echo ""

# Deploy all resources
echo -e "${YELLOW}[5/6] Deploying Kubernetes resources...${NC}"

# Create namespace first
kubectl apply -f k8s/base/namespace.yaml

# Deploy in order
kubectl apply -f k8s/base/configmap.yaml
echo -e "  ${GREEN}✓${NC} ConfigMap deployed"

# Deploy Redpanda
kubectl apply -f k8s/base/redpanda.yaml
echo -e "  ${GREEN}✓${NC} Redpanda (Kafka) deployed"

# Wait for Redpanda
echo -e "  ${YELLOW}Waiting for Redpanda to be ready...${NC}"
kubectl wait --for=condition=ready pod -l app=redpanda -n mini-amazon --timeout=120s 2>/dev/null || true
sleep 10

# Deploy applications
kubectl apply -f k8s/apps/
echo -e "  ${GREEN}✓${NC} Applications deployed"

# Deploy HPA
kubectl apply -f k8s/base/hpa.yaml
echo -e "  ${GREEN}✓${NC} HorizontalPodAutoscalers deployed"

# Deploy PDB
kubectl apply -f k8s/base/pdb.yaml
echo -e "  ${GREEN}✓${NC} PodDisruptionBudgets deployed"

# Deploy Ingress
kubectl apply -f k8s/base/ingress.yaml
echo -e "  ${GREEN}✓${NC} Ingress deployed"

# Install NGINX Ingress Controller
echo -e "  Installing NGINX Ingress Controller..."
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml > /dev/null 2>&1
kubectl wait --namespace ingress-nginx --for=condition=ready pod --selector=app.kubernetes.io/component=controller --timeout=120s 2>/dev/null || true
echo -e "  ${GREEN}✓${NC} NGINX Ingress Controller installed"

# Deploy Metrics Server for HPA
kubectl apply -f k8s/monitoring/metrics-server.yaml
echo -e "  ${GREEN}✓${NC} Metrics Server deployed"

echo ""

# Final status
echo -e "${YELLOW}[6/6] Final status...${NC}"
echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║         Mini Amazon is running on K8s!       ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════╝${NC}"
echo ""
echo -e "  ${GREEN}Pods:${NC}"
kubectl get pods -n mini-amazon
echo ""
echo -e "  ${GREEN}Services:${NC}"
kubectl get svc -n mini-amazon
echo ""
echo -e "  ${GREEN}HPA:${NC}"
kubectl get hpa -n mini-amazon
echo ""
echo -e "  ${GREEN}Ingress:${NC}"
kubectl get ingress -n mini-amazon
echo ""
echo -e "  ${GREEN}Access endpoints:${NC}"
echo -e "    Order Service:      ${CYAN}http://localhost:3001${NC}"
echo -e "    Email Service:      ${CYAN}http://localhost:3002${NC}"
echo -e "    Inventory Service:  ${CYAN}http://localhost:3003${NC}"
echo -e "    Analytics Service:  ${CYAN}http://localhost:3004${NC}"
echo -e "    Redpanda Console:   ${CYAN}http://localhost:8080${NC}"
echo -e "    Ingress:            ${CYAN}http://mini-amazon.local${NC} (add to /etc/hosts)"
echo ""
echo -e "  ${YELLOW}To test:${NC}"
echo -e "    curl http://localhost:3001/orders   (create an order)"
echo -e "    curl http://localhost:3002/stats    (check email stats)"
echo -e "    kubectl get pods -n mini-amazon -w  (watch pods)"
echo ""
echo -e "  ${YELLOW}To delete:${NC}"
echo -e "    kind delete cluster --name mini-amazon"
echo ""
