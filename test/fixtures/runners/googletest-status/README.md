# Native GoogleTest status controls

These reports were generated with GoogleTest v1.17.0 (commit
`52eb8108c5bdec04579160ae17225d66034bd723`) from `status_fixture.cc`.
Only timestamps and elapsed time were normalized. Test names, source-file
metadata, status and result attributes, counts and testcase elements are unchanged.

Build with C++17, pthread, GoogleTest's `googletest/src/gtest-all.cc` and its
root and `include` directories on the include path. Run the resulting binary:

- `--gtest_output=xml:default.xml`: second case disabled, runner exit 0.
- `--gtest_also_run_disabled_tests --gtest_output=xml:enabled.xml`: same case actually runs, runner exit 0.

The disabled testcase has no `<skipped/>` child; the producer emits
`status="notrun" result="suppressed"`. With explicit enablement it instead
emits `status="run" result="completed"`. The disabled count is not sufficient
to distinguish these runs. The fixture checks the actual testcase state.

The title-mapping controls use the same binary:

- `--gtest_filter=Arithmetic.Addition --gtest_output=xml:mapping-exact.xml`.
- `--gtest_filter=Arithmetic.DISABLED_SecondAddition --gtest_also_run_disabled_tests --gtest_output=xml:mapping-collision.xml`.

Both runs exit 0 and contain exactly one executed testcase. The latter does
not contain the reported title `Addition`; sharing a non-delimited string
suffix must not attach that mapped criterion to `DISABLED_SecondAddition`.
