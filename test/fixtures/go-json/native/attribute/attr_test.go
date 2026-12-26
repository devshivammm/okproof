package attribute
import "testing"
func TestTagged(t *testing.T) {
  t.Attr("category", "neutral")
  t.Attr("okproof", "501.shared")
  t.Attr("empty", "")
  t.Run("child",func(t *testing.T) { t.Attr("category","nested") })
}
