use std::{future::Future, io, time::Duration};
use tokio::sync::watch;

// The deadline begins at SIGTERM/Ctrl+C, not when the server starts.
// HTTP draining, worker recovery and pool shutdown all share this one budget.
pub async fn bounded<F: Future>(
    drain: F,
    mut shutdown: watch::Receiver<bool>,
    grace: Duration,
) -> io::Result<F::Output> {
    tokio::select! {
        biased;
        result = drain => Ok(result),
        _ = async {
            if shutdown.wait_for(|stop| *stop).await.is_err() {
                std::future::pending::<()>().await;
            }
            tokio::time::sleep(grace).await;
        } => {
            tracing::error!(seconds = grace.as_secs(), "Graceful shutdown deadline exceeded; interrupted jobs will recover on restart");
            Err(io::Error::new(io::ErrorKind::TimedOut, "Graceful shutdown deadline exceeded"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn deadline_does_not_run_before_shutdown_signal() {
        let (_sender, receiver) = watch::channel(false);
        let result = bounded(
            async {
                tokio::time::sleep(Duration::from_millis(30)).await;
                7
            },
            receiver,
            Duration::from_millis(5),
        )
        .await
        .unwrap();
        assert_eq!(result, 7);
    }

    #[tokio::test]
    async fn stalled_drain_is_bounded_after_signal() {
        let (sender, receiver) = watch::channel(false);
        sender.send(true).unwrap();
        let result = bounded(
            std::future::pending::<()>(),
            receiver,
            Duration::from_millis(5),
        )
        .await;
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
    }

    #[tokio::test]
    async fn completed_drain_returns_normally_after_signal() {
        let (sender, receiver) = watch::channel(false);
        sender.send(true).unwrap();
        assert_eq!(
            bounded(async { 9 }, receiver, Duration::from_secs(1))
                .await
                .unwrap(),
            9
        );
    }
}
