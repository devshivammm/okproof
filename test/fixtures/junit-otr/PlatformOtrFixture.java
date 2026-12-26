import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import java.util.stream.Stream;
import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.*;

class PlatformOtrFixture {
  @Test @DisplayName("Blue palette present [okproof:71.blue]")
  void blue(TestReporter reporter) { reporter.publishEntry("fixture", "neutral observation"); assertEquals("blue", " blue ".trim()); }
  @Test @Tag("okproof:71.tag") @DisplayName("Tagged green")
  void explicitTag() { assertTrue("green".startsWith("g")); }
  @Nested @Tag("okproof:71.suite") @DisplayName("Nested suite [okproof:71.parent]")
  class Inner {
    @Test @DisplayName("Shape round [okproof:71.nested]")
    void child() { assertEquals("round", "ROUND".toLowerCase()); }
    @Test @DisplayName("No leaf claim")
    void noClaim() { assertEquals(2, "ab".length()); }
  }
  @TestFactory @DisplayName("Dynamic factory [okproof:71.factory]")
  Stream<DynamicTest> factory() {
    return Stream.of(DynamicTest.dynamicTest("Dynamic numeral [okproof:71.dynamic]", () -> assertEquals(2, 1+1)));
  }
  @ParameterizedTest(name="Repeated display [okproof:71.rows]") @ValueSource(ints={1,2})
  void rows(int n) { assertTrue(n > 0); }
  @Test @Disabled("neutral disabled fixture") @DisplayName("Disabled [okproof:71.skip]")
  void disabled() { fail("must not execute"); }
  @Test @DisplayName("Aborted [okproof:71.abort]")
  void aborted() { assumeTrue(false); fail("must not execute"); }
  @Test @DisplayName("Failed [okproof:71.fail]")
  void failing() { assertEquals("red", "blue"); }
}
