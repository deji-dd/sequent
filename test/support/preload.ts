// Runs before any test module is imported. The API guard is fail-closed, so
// the existing API suites need a token present; individual auth tests may
// temporarily unset it to exercise the fail-closed behavior.
process.env.SEQUENT_API_TOKEN ??= 'sequent-test-token';
// Never let the default suite discover and mutate a locally reachable database
// (for example a developer's or production socket). DB tests opt back in with
// TEST_DATABASE_URL / DATABASE_URL.
process.env.SEQUENT_PERSISTENCE ??= 'memory';
