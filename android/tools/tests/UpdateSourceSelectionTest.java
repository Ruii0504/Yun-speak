package com.qingshuo.mic;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicInteger;

/** Plain JVM regression: runs the exact source selection used by AndroidUpdateManager. */
public final class UpdateSourceSelectionTest {
  public static void main(String[] args) throws Exception {
    AtomicInteger githubCalls = new AtomicInteger();
    UpdateSourceSelection.Check<String> github = () -> { githubCalls.incrementAndGet(); return "github update"; };
    UpdateSourceSelection.Check<String> badLan = () -> { throw new IOException("offline or invalid manifest"); };

    UpdateSourceSelection.Result<String> empty = UpdateSourceSelection.select(() -> null, github);
    require(empty.fromLan && empty.update == null && githubCalls.get() == 0, "explicit LAN unavailable must not request GitHub");
    require(UpdateSourceSelection.select(() -> "lan update", github).fromLan && githubCalls.get() == 0, "LAN takes priority");
    require(!UpdateSourceSelection.select(badLan, github).fromLan && githubCalls.get() == 1, "failed LAN falls back");

    long now = 1_800_000_000_000L, day = 86_400_000L;
    require(UpdateSourceSelection.isThrottled(now, now - 1) && !UpdateSourceSelection.isThrottled(now, now - day),
        "cooldowns apply only inside the 24-hour window for each supplied timestamp");
    require(!UpdateSourceSelection.isThrottled(now, 0) && !UpdateSourceSelection.isThrottled(now, now + 1),
        "no completion or backward clock must not block checking");
    long lanCompleted = now, githubCompleted = 0L;
    require(UpdateSourceSelection.isThrottled(now + 1, lanCompleted)
            && !UpdateSourceSelection.isThrottled(now + 1, githubCompleted),
        "LAN and GitHub retain independent completion timestamps");
    require("github update".equals(UpdateSourceSelection.select(null, github).update) && githubCalls.get() == 2,
        "an unpaired phone can use GitHub");

    AtomicInteger silentLanCalls = new AtomicInteger(), silentGithubCalls = new AtomicInteger();
    long[] lastChecks = {0L, 0L};
    UpdateSourceSelection.Check<String> noPcUpdate = () -> { silentLanCalls.incrementAndGet(); return null; };
    UpdateSourceSelection.Check<String> silentGithub = () -> { silentGithubCalls.incrementAndGet(); return "github update"; };
    for (int homeReturn = 0; homeReturn < 2; homeReturn++) {
      long checkAt = now + homeReturn * 1000L;
      boolean allowLan = !UpdateSourceSelection.isThrottled(checkAt, lastChecks[0]);
      if (UpdateSourceSelection.shouldSkipSilentCheck(true, false, allowLan)) continue;
      boolean allowGithub = !UpdateSourceSelection.isThrottled(checkAt, lastChecks[1]);
      if (!allowLan && !allowGithub) continue;
      UpdateSourceSelection.Result<String> result = UpdateSourceSelection.select(
          allowLan ? noPcUpdate : null, allowGithub ? silentGithub : null);
      if (result.fromLan) lastChecks[0] = checkAt; // LAN available:false is a completed check.
      else lastChecks[1] = checkAt;
    }
    require(silentLanCalls.get() == 1 && silentGithubCalls.get() == 0,
        "after LAN available:false, the next silent home check during LAN cooldown must not request GitHub");
    require(UpdateSourceSelection.shouldSkipSilentCheck(true, false, false)
            && !UpdateSourceSelection.shouldSkipSilentCheck(false, false, false)
            && !UpdateSourceSelection.shouldSkipSilentCheck(true, true, false),
        "only a paired silent check with LAN cooling is skipped");

    // Network exceptions and HTTP 500 both reach the shared handler without an explicit recheck flag.
    require(UpdateSourceSelection.requiresRecheckAfterDownloadFailure(true, true, false, false),
        "GitHub download network failure exits the old pending update even after manifest confirmation");
    require(UpdateSourceSelection.requiresRecheckAfterDownloadFailure(true, true, false, false),
        "GitHub HTTP 500 exits the old pending update even if it is not tagged for recheck");
    require(UpdateSourceSelection.requiresRecheckAfterDownloadFailure(true, false, false, false),
        "failure while refreshing the GitHub manifest returns to update selection");
    require(UpdateSourceSelection.requiresRecheckAfterDownloadFailure(true, true, true, false),
        "APK validation failure still requires rechecking");
    expectIo(() -> UpdateSourceSelection.select(badLan, null));
    expectIo(() -> UpdateSourceSelection.select(badLan, () -> { throw new IOException("GitHub offline"); }));
    System.out.println("Verified Android update source cooldown and download recheck regressions on the host JVM.");
  }

  private static void expectIo(UpdateSourceSelection.Check<?> action) throws Exception {
    try { action.run(); }
    catch (IOException expected) { return; }
    throw new AssertionError("A failed check must not be reported as completed");
  }

  private static void require(boolean condition, String description) {
    if (!condition) throw new AssertionError(description);
  }
}
