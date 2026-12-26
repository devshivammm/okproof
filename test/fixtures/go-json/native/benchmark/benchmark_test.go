package benchmark
import "testing"
func TestShared(t *testing.T) {}
func BenchmarkWork(b *testing.B) { for i:=0;i<b.N;i++ {} }
