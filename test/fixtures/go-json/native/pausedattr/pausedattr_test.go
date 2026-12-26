package pausedattr
import "testing"
func TestParent(t *testing.T) {
  start := make(chan struct{})
  done := make(chan struct{})
  t.Run("child",func(child *testing.T) {
    go func() { <-start; child.Attr("category","paused"); close(done) }()
    child.Parallel()
  })
  close(start)
  <-done
}
