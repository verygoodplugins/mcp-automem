---
description: Check AutoMem service health and connection status
---

# Memory Health Check

Verify the AutoMem memory service is working:

1. **Check Service Health**:
   ```javascript
   check_database_health()
   ```

2. **Report Status**:
   - Overall health status (healthy/error)
   - FalkorDB graph database status
   - Qdrant vector database status
   - Any error messages

3. **Troubleshooting** (if unhealthy):
   - Local connection: check the saved AutoMem API URL and API key, and that the AutoMem service is running
   - Remote connection: sign in again from the host's MCP settings, and check that the MCP bridge is reachable

4. **Confirm the Credential**: the health check does not test it, so a healthy result can
   still come with a rejected key or sign-in. Run one small recall to confirm:
   ```javascript
   recall_memory({ tags: ["preference"], limit: 1 })
   ```

Present the health status clearly with any issues highlighted.
