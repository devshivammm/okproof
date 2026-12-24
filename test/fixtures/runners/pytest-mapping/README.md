# Native pytest file metadata fixtures

Generated with pytest 9.2.0 on Python 3.12 using the neutral `test_tokens.py` in this folder (copy it to a temporary directory, then run):

```sh
python -m pytest -q -o junit_family=xunit1 --junitxml=xunit1.xml test_tokens.py
python -m pytest -q -o junit_family=xunit2 --junitxml=xunit2.xml test_tokens.py
python -m pytest -q -o junit_family=xunit1 --junitxml=omitted.xml test_tokens.py::test_empty_slice
```

The first two runs passed two tests; the last passed one. The captured XML removes only the environment-specific suite hostname and timestamp (XML serialization formatting aside). xunit1 carries testcase file attributes; xunit2 omits them. No assertion counts were added. These reports test file-qualified mapping diagnostics, not stronger assertion evidence.
