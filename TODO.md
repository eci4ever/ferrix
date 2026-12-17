# Ferrix roadmap to v1.0

Prioritize reliability and validation before adding major features.

- [ ] **Performance audit** (#366, in progress). Measure CPU, memory, database queries and polling. Start with telemetry history and operations pages. Storage worker and Capacity benchmarks added in #368. Deployment and Trivy benchmarks added in #370. Large upload, build and Home soak test added in #372.
- [ ] **Security audit**. Review tenant boundaries, permissions, credential storage, dependencies and deployment isolation.
- [ ] **Disaster recovery**. Rehearse host loss and restore from independent backups. Record recovery time and data loss.
- [ ] **UX and mobile**. Review navigation, long tables, dialogs, keyboard access and small screens.
- [ ] **Load testing**. #368 covers 100 projects and 2,000 services. #370 covers 64 concurrent HTTP sessions during deployment. #372 combines both scales with repeated large builds. #374 covers mixed reads and writes in four organizations. Next measure saturation and recovery under traffic spikes.
- [ ] **Stable v1.0.0 release**. Validate upgrades, rollback procedures, documentation and release checks.
