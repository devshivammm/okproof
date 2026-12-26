package beta
import ("testing"; "time"; "os")
func TestShared(t *testing.T) { t.Parallel(); time.Sleep(30*time.Millisecond); if os.Getenv("NEUTRAL_FAIL")=="yes" { t.Error("neutral wrong value") } }
func TestNested(t *testing.T) { t.Run("child",func(t *testing.T) { t.Parallel() }) }
