package com.qingshuo.mic;

/** Source priority and successful-check cooldown, independent of Android and HTTP. */
final class UpdateSourceSelection {
  private static final long CHECK_INTERVAL_MS = 24L * 60L * 60L * 1000L;

  interface Check<T> { T run() throws Exception; }

  static final class Result<T> {
    final boolean fromLan;
    final T update;
    Result(boolean fromLan, T update) { this.fromLan = fromLan; this.update = update; }
  }

  static <T> Result<T> select(Check<T> lan, Check<T> github) throws Exception {
    if (lan != null) {
      try {
        // A successful null result is authoritative (available:false), not an error.
        return new Result<>(true, lan.run());
      } catch (Exception failure) {
        if (github == null) throw failure;
      }
    }
    if (github == null) throw new IllegalStateException("No allowed update source");
    return new Result<>(false, github.run());
  }

  static boolean isThrottled(long now, long lastCompleted) {
    return lastCompleted > 0L && now >= lastCompleted && now - lastCompleted < CHECK_INTERVAL_MS;
  }

  static boolean shouldSkipSilentCheck(boolean paired, boolean manual, boolean allowLan) {
    return paired && !manual && !allowLan;
  }

  // A failed GitHub download must release the cached Release binding so a fresh check can select a new one.
  static boolean requiresRecheckAfterDownloadFailure(boolean githubSource, boolean manifestConfirmed,
      boolean verifying, boolean explicitRecheck) {
    return githubSource || !manifestConfirmed || verifying || explicitRecheck;
  }
}
