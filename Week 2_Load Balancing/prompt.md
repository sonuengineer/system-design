Architecture:

User
 ↓
Nginx
 ↓
Node1
Node2
Node3


Create a Docker Compose project with:

- Nginx
- 3 Node.js instances

Each instance should return:

{
  "server": "instance-x"
}

Configure Nginx Round Robin load balancing.

Create k6 test with 1000 users.

Show how to verify traffic distribution.


k6 Test:

k6 run --vus 1000 --duration 30s test.js

Practice:

Kill Node2

Observe failover behavior.