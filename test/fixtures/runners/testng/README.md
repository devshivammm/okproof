# Native TestNG 7.13.0 pilot

Generated with two distinct parameter objects sharing the same rendered value. Clean run passed; the a-first and b-first variants each recovered one retry with different observed execution orders. Hostnames in JUnit output were redacted; trailing horizontal whitespace in exception text was trimmed. The recorded statuses, timing, retry markers and row data are unchanged. The native XML preserves a retry marker and exception; the legacy JUnit report does not preserve retry association or row identity. No assertions are inferred.

Regenerate with TestNG 7.13.0 and its pinned runtime dependencies on the Java classpath (OpenJDK 21 was used):
- `java -Dpilot.clean=true -cp 'jars/*' IdenticalPilot.java native-clean`
- `java -cp 'jars/*' IdenticalPilot.java native-a-first`
- `java -Dpilot.bFirst=true -cp 'jars/*' IdenticalPilot.java native-b-first`

Expected runner exits: 0, 2, 2 (the TestNG skipped-results bit for the retry runs). A-first observed A pass, B fail, B pass; B-first observed B fail, B pass, A pass. Both reports serialize PASS/SKIP/PASS. The Java fixture records distinct object identity independently of display text. The regression tests use captured XML, not a live Java dependency.
