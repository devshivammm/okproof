import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.testng.*;
import org.testng.annotations.*;
import org.testng.xml.*;
import java.util.*;

public class IdenticalPilot {
  static final boolean bFirst = Boolean.getBoolean("pilot.bFirst");
  static final CountDownLatch aDone = new CountDownLatch(1), bDone = new CountDownLatch(1);
  public static final class Row {
    final String fixtureId;
    final AtomicInteger attempts = new AtomicInteger();
    Row(String fixtureId) { this.fixtureId = fixtureId; }
    @Override public String toString() { return "identical visible value"; }
  }
  static final Row a = new Row("A"), b = new Row("B");
  public static class Retry implements IRetryAnalyzer {
    public boolean retry(ITestResult result) {
      Row row = (Row) result.getParameters()[0];
      return row == b && row.attempts.get() == 1;
    }
  }
  public static class Rows {
    @DataProvider(name = "rows", parallel = true)
    public Object[][] rows() { return new Object[][] {{a}, {b}}; }
    @Test(dataProvider = "rows", retryAnalyzer = Retry.class,
          testName = "same display [okproof:501.shared]",
          description = "same display name [okproof:501.shared]")
    public void sameDisplayName(Row row) throws InterruptedException {
      int attempt = row.attempts.incrementAndGet();
      if (!bFirst && row == b && attempt == 1) {
        if (!aDone.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("A did not finish");
        Thread.sleep(120);
      }
      if (bFirst && row == a) {
        if (!bDone.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("B retry did not finish");
        Thread.sleep(120);
      }
      boolean pass = row == a || attempt > 1 || Boolean.getBoolean("pilot.clean");
      System.out.printf("fixtureId=%s visible=%s attempt=%d outcome=%s thread=%s%n",
          row.fixtureId, row.toString(), attempt, pass ? "PASS" : "FAIL", Thread.currentThread().getName());
      if (row == a) aDone.countDown();
      if (row == b && pass) bDone.countDown();
      Assert.assertTrue(pass, "controlled first-attempt failure");
    }
  }
  public static void main(String[] args) {
    XmlSuite suite = new XmlSuite();
    suite.setName("Neutral identical-representation parallel suite");
    suite.setDataProviderThreadCount(2);
    XmlTest test = new XmlTest(suite);
    test.setName("same display [okproof:501.shared]");
    test.setXmlClasses(List.of(new XmlClass(Rows.class)));
    TestNG runner = new TestNG();
    runner.setXmlSuites(List.of(suite)); runner.setOutputDirectory(args[0]);
    runner.setUseDefaultListeners(true); runner.run(); System.exit(runner.getStatus());
  }
}
