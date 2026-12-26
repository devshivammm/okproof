package alpha
import ("testing"; "time"; "os")
func TestShared(t *testing.T) { t.Parallel(); time.Sleep(30*time.Millisecond) }
func TestNested(t *testing.T) {
  t.Run("child",func(t *testing.T) { t.Parallel(); if 2+2!=4 { t.Fatal("unexpected") } })
  t.Run("skip",func(t *testing.T) { t.Skip("neutral control") })
}
func TestInterrupted(t *testing.T) { if os.Getenv("NEUTRAL_INTERRUPT")=="yes" { time.Sleep(3*time.Second) } }
