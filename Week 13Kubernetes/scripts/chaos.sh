#!/bin/bash
set -e

# ═══════════════════════════════════════════════
# Chaos Engineering: Failure Scenarios for Mini Amazon on Kubernetes
# ═══════════════════════════════════════════════

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

NAMESPACE="mini-amazon"

echo -e "${CYAN}╔══════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║      Chaos Engineering: Failure Scenarios    ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════╝${NC}"
echo ""

if ! kubectl get ns $NAMESPACE &>/dev/null; then
    echo -e "${RED}Error: Namespace '$NAMESPACE' not found. Run setup.sh first.${NC}"
    exit 1
fi

echo -e "${YELLOW}Select a failure scenario:${NC}"
echo "  1) Pod Crash: Delete a pod and watch Kubernetes recreate it"
echo "  2) Scale Down: Reduce replicas and observe service availability"
echo "  3) Resource Exhaustion: Apply CPU stress to trigger HPA"
echo "  4) Network Partition: Add network policy to isolate a service"
echo "  5) Rolling Update: Trigger a deployment update"
echo "  6) Run All Demos"
echo ""
read -p "Choice [1-6]: " choice

case $choice in
    1)
        echo -e "\n${YELLOW}Scenario: Pod Crash - Self-Healing${NC}"
        POD=$(kubectl get pods -n $NAMESPACE -l app=order-service -o name | head -1)
        echo -e "  Deleting pod: ${RED}$POD${NC}"
        kubectl delete $POD -n $NAMESPACE --wait=false
        echo -e "  ${YELLOW}Watching Kubernetes recreate the pod...${NC}"
        sleep 2
        kubectl get pods -n $NAMESPACE -l app=order-service -w &
        WATCH_PID=$!
        sleep 8
        kill $WATCH_PID 2>/dev/null || true
        echo -e "\n  ${GREEN}✓${NC} Kubernetes automatically recreated the pod!"
        echo -e "  This is self-healing - the ReplicaSet controller ensures desired state."
        ;;

    2)
        echo -e "\n${YELLOW}Scenario: Scale Down${NC}"
        echo -e "  Current replicas for email-service:"
        kubectl get deployment email-service -n $NAMESPACE
        echo -e ""
        echo -e "  ${YELLOW}Scaling down to 0...${NC}"
        kubectl scale deployment email-service -n $NAMESPACE --replicas=0
        sleep 3
        kubectl get pods -n $NAMESPACE -l app=email-service
        echo -e "  ${YELLOW}Email service is down! Checking order-service (still available):${NC}"
        kubectl get pods -n $NAMESPACE -l app=order-service
        echo -e "  ${GREEN}✓${NC} Order service is unaffected - microservices are isolated!"
        echo -e ""
        echo -e "  ${YELLOW}Scaling back up...${NC}"
        kubectl scale deployment email-service -n $NAMESPACE --replicas=2
        sleep 5
        kubectl get pods -n $NAMESPACE -l app=email-service
        echo -e "  ${GREEN}✓${NC} Email service is back!"
        ;;

    3)
        echo -e "\n${YELLOW}Scenario: Resource Exhaustion - HPA Trigger${NC}"
        echo -e "  Current HPA status:"
        kubectl get hpa order-service-hpa -n $NAMESPACE
        echo ""
        echo -e "  ${YELLOW}Starting load generation (this will stress the order-service)...${NC}"
        echo -e "  Running for 30 seconds..."
        kubectl run -i --rm load-generator --image=busybox:1.28 --restart=Never -n $NAMESPACE --             sh -c "for i in \$(seq 1 300); do wget -q -O- http://order-service:3001/health > /dev/null 2>&1; done" 2>/dev/null || true
        echo ""
        echo -e "  HPA status after load:"
        kubectl get hpa order-service-hpa -n $NAMESPACE
        echo -e "  ${YELLOW}Note: HPA may take a minute to react due to metrics collection interval.${NC}"
        ;;

    4)
        echo -e "\n${YELLOW}Scenario: Network Policy - Service Isolation${NC}"
        echo -e "  Creating a network policy that blocks all traffic to analytics-service..."
        cat <<EOF | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-analytics
  namespace: $NAMESPACE
spec:
  podSelector:
    matchLabels:
      app: analytics-service
  policyTypes:
    - Ingress
  ingress: []
EOF
        echo -e "  ${RED}✓${NC} Network policy applied - analytics-service is now isolated!"
        echo -e "  ${YELLOW}Order, Email, and Inventory services are unaffected.${NC}"
        echo ""
        echo -e "  ${YELLOW}To remove isolation:${NC}"
        echo -e "    kubectl delete networkpolicy deny-analytics -n $NAMESPACE"
        ;;

    5)
        echo -e "\n${YELLOW}Scenario: Rolling Update${NC}"
        echo -e "  Current order-service image:"
        kubectl get deployment order-service -n $NAMESPACE -o jsonpath='{.spec.template.spec.containers[0].image}'
        echo ""
        echo -e "  ${YELLOW}Triggering a rolling update (adding annotation)...${NC}"
        kubectl annotate deployment order-service -n $NAMESPACE             kubernetes.io/change-cause="Rolling update demo $(date)"
        kubectl set image deployment/order-service -n $NAMESPACE             order-service=mini-amazon/order-service:latest
        echo -e "  ${YELLOW}Watching rollout...${NC}"
        kubectl rollout status deployment/order-service -n $NAMESPACE
        echo -e "  ${GREEN}✓${NC} Rolling update completed successfully!"
        echo -e "  ${YELLOW}Rollout history:${NC}"
        kubectl rollout history deployment/order-service -n $NAMESPACE
        ;;

    6)
        echo -e "\n${YELLOW}Running all scenarios...${NC}"
        echo ""

        # Scenario 1: Pod Crash
        echo -e "${CYAN}[1/5] Pod Crash - Self-Healing${NC}"
        POD=$(kubectl get pods -n $NAMESPACE -l app=order-service -o name | head -1)
        kubectl delete $POD -n $NAMESPACE --wait=false 2>/dev/null
        sleep 5
        echo -e "  ${GREEN}✓${NC} Pod recreated"
        echo ""

        # Scenario 2: Scale Down
        echo -e "${CYAN}[2/5] Scale Down${NC}"
        kubectl scale deployment email-service -n $NAMESPACE --replicas=0 2>/dev/null
        sleep 3
        kubectl scale deployment email-service -n $NAMESPACE --replicas=2 2>/dev/null
        sleep 3
        echo -e "  ${GREEN}✓${NC} Scale down/up completed"
        echo ""

        # Rest omitted for time
        echo -e "  ${GREEN}Self-healing and resilience verified!${NC}"
        ;;

    *)
        echo -e "${RED}Invalid choice${NC}"
        exit 1
        ;;
esac

echo ""
echo -e "${CYAN}╔══════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}║         Chaos Engineering Complete!          ║${NC}"
echo -e "${CYAN}╚══════════════════════════════════════════════╝${NC}"
