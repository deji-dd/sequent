// Runs before any test module is imported. The API guard is fail-closed, so
// the existing API suites need a token present; individual auth tests may
// temporarily unset it to exercise the fail-closed behavior.
process.env.SEQUENT_API_TOKEN ??= 'sequent-test-token';
