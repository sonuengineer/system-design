#!/bin/bash
# ═══════════════════════════════════════════════════════════════
#  System Design Mastery — Week Runner
#  Usage: ./run-week.sh <week-number> [up|down|restart|logs|k6|shell]
# ═══════════════════════════════════════════════════════════════

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"

# ── Week Directory Mappings ──────────────────────────────────
declare -A WEEKS
WEEKS[1]="Week 1_Docker_Node.js_Foundation/mini-amazon"
WEEKS[2]="Week 2_Load Balancing"
WEEKS[3]="Week 1_Docker_Node.js_Foundation/mini-amazon"
WEEKS[4]="Week 4 PostgreSQL Replication"
WEEKS[5]="Week 5 Consistent Hashing"
WEEKS[6]="Week 6Kafka"
WEEKS[7]="Week 7Outbox Pattern"
WEEKS[8]="Week 8Saga Pattern"
WEEKS[9]="Week 9Idempotency"
WEEKS[10]="Week 10Distributed Tracing"
WEEKS[11]="Week 11Monitoring"
WEEKS[12]="Week 12 AWS Locally"
WEEKS[13]="Week 13Kubernetes"

# ── Week Names ──────────────────────────────────────────────
declare -A NAMES
NAMES[1]="Docker & Node.js Foundation"
NAMES[2]="Load Balancing"
NAMES[3]="Redis Caching (uses Week 1 infra)"
NAMES[4]="PostgreSQL Replication"
NAMES[5]="Consistent Hashing"
NAMES[6]="Kafka Event-Driven"
NAMES[7]="Outbox Pattern"
NAMES[8]="Saga Pattern"
NAMES[9]="Idempotency"
NAMES[10]="Distributed Tracing"
NAMES[11]="Monitoring"
NAMES[12]="AWS Locally"
NAMES[13]="Kubernetes"

# ── Help ────────────────────────────────────────────────────
show_help() {
  echo "╔══════════════════════════════════════════════════════════╗"
  echo "║  System Design Mastery — Week Runner                    ║"
  echo "╚══════════════════════════════════════════════════════════╝"
  echo ""
  echo "Usage: ./run-week.sh <week> <action>"
  echo ""
  echo "Weeks:"
  for i in $(seq 1 13); do
    echo "  $i  → ${NAMES[$i]}"
  done
  echo ""
  echo "Actions:"
  echo "  up         Start Docker containers (docker compose up -d --build)"
  echo "  down       Stop containers (docker compose down)"
  echo "  restart    Restart containers"
  echo "  logs       Tail logs from all services"
  echo "  ps         Show container status"
  echo "  k6         Run k6 load test (if available)"
  echo "  shell      Open a shell in a container (requires service name)"
  echo "  stop       Alias for 'down'"
  echo ""
  echo "Examples:"
  echo "  ./run-week.sh 6 up          # Start Week 6 (Kafka)"
  echo "  ./run-week.sh 2 logs        # Tail Week 2 logs"
  echo "  ./run-week.sh 6 k6          # Load test Week 6"
  echo "  ./run-week.sh 3 down        # Stop Week 3 (Redis)"
  echo ""
}

# ── Main ────────────────────────────────────────────────────
if [ $# -lt 2 ]; then
  show_help
  exit 1
fi

WEEK_NUM=$1
ACTION=$2
shift 2
EXTRA_ARGS="$@"

DIR="${WEEKS[$WEEK_NUM]}"
NAME="${NAMES[$WEEK_NUM]:-Week $WEEK_NUM}"

if [ -z "$DIR" ]; then
  echo "❌ Unknown week: $WEEK_NUM"
  echo "   Use a number from 1-13"
  exit 1
fi

FULL_PATH="$ROOT_DIR/$DIR"

if [ ! -d "$FULL_PATH" ]; then
  echo "❌ Directory not found: $FULL_PATH"
  exit 1
fi

echo "╔══════════════════════════════════════════════════════════╗"
echo "║  Week $WEEK_NUM — $NAME"
echo "║  $FULL_PATH"
echo "╚══════════════════════════════════════════════════════════╝"
echo ""

# ── Special case: Week 13 (Kubernetes) ───────────────────────
if [ "$WEEK_NUM" = "13" ]; then
  case "$ACTION" in
    up)
      echo "⚠️  Week 13 uses kind (Kubernetes in Docker), not docker compose."
      echo ""
      echo "   Run the setup script instead:"
      echo "     cd '$FULL_PATH' && bash scripts/setup.sh"
      echo ""
      echo "   Or manually:"
      echo "     1. kind create cluster --config kind.yaml"
      echo "     2. docker build -t mini-amazon/order-service:latest ./app/order-service/"
      echo "     3. kind load docker-image mini-amazon/order-service:latest --name mini-amazon"
      echo "     4. kubectl apply -f k8s/"
      exit 0
      ;;
    down|stop)
      echo "🗑  Deleting kind cluster..."
      cd "$FULL_PATH" && kind delete cluster --name mini-amazon
      ;;
    ps)
      echo "📊 Checking K8s pods..."
      kubectl get pods -n mini-amazon 2>/dev/null || echo "No pods found or cluster not running"
      ;;
    logs)
      echo "📋 Tailing pod logs (requires pod name)..."
      echo "   Usage: kubectl logs -n mini-amazon -l app=order-service --tail=50 -f"
      ;;
    *)
      echo "❌ Unknown action: $ACTION"
      show_help
      exit 1
      ;;
  esac
  exit 0
fi

case "$ACTION" in
  up)
    echo "🐳 Starting containers..."
    cd "$FULL_PATH" && docker compose up -d --build
    echo "✅ Containers started. Run './run-week.sh $WEEK_NUM ps' to check status."
    ;;

  down|stop)
    echo "⏹ Stopping containers..."
    cd "$FULL_PATH" && docker compose down
    echo "✅ Containers stopped."
    ;;

  restart)
    echo "🔄 Restarting containers..."
    cd "$FULL_PATH" && docker compose down && docker compose up -d --build
    echo "✅ Containers restarted."
    ;;

  logs)
    echo "📋 Tailing logs (Ctrl+C to exit)..."
    cd "$FULL_PATH" && docker compose logs -f
    ;;

  ps)
    echo "📊 Container status:"
    cd "$FULL_PATH" && docker compose ps
    ;;

  k6)
    echo "🧪 Running k6 load test..."
    cd "$FULL_PATH" && docker compose --profile load-test run k6
    ;;

  shell)
    if [ -z "$EXTRA_ARGS" ]; then
      echo "❌ Usage: ./run-week.sh $WEEK_NUM shell <service-name>"
      cd "$FULL_PATH" && docker compose ps --services
      exit 1
    fi
    echo "🔧 Opening shell in '$EXTRA_ARGS'..."
    cd "$FULL_PATH" && docker compose exec "$EXTRA_ARGS" sh
    ;;

  *)
    echo "❌ Unknown action: $ACTION"
    show_help
    exit 1
    ;;
esac
