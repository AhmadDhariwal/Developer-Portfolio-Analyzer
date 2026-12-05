# Remaining production placement gates

- Qualify the intended process manager and host termination behavior, including signal delivery, kill deadlines, resource reclamation and restart ordering. The Windows fixture uses IPC to invoke the application's registered shutdown path and a blocked event loop to simulate a resumed process.
- Verify the production MongoDB topology and Redis partitions, provider rate budgets, provider timeout behavior, and E1's coordinated rollout and reconciliation procedures. The isolated socket interruption establishes local fencing behavior.
- Measure production-shaped mixed traffic, queue volumes, latency and capacity. The loopback benchmark compares equivalent notification reads plus controlled email work and cannot establish an operating SLO.
- Approve any historical report reconstruction separately. Future requirements to replay historical windows need reliable point-in-time inputs and product decisions about which late reports to send. Provider acknowledgement and reconciliation policies need provider and product approval.

Keep the accepted combined placement until the deployment and rollback gates in [E2](../p1.8e2/DEPLOYMENT-AND-ROLLBACK.md) and the checks above have been exercised.
