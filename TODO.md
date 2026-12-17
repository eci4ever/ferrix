# Ferrix roadmap to v1.0

Prioritize reliability and validation before adding major features.

- [ ] **Performance audit** (#366, in progress). Measure CPU, memory, database queries and polling. Start with telemetry history and operations pages. Profile worker CPU and peak memory under sustained load next.
- [ ] **Security audit**. Review tenant boundaries, permissions, credential storage, dependencies and deployment isolation.
- [ ] **Disaster recovery**. Rehearse host loss and restore from independent backups. Record recovery time and data loss.
- [ ] **UX and mobile**. Review navigation, long tables, dialogs, keyboard access and small screens.
- [ ] **Load testing**. Simulate many projects, services and concurrent users. Record latency, throughput and resource limits.
- [ ] **Stable v1.0.0 release**. Validate upgrades, rollback procedures, documentation and release checks.
