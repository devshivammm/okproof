using NUnit.Framework;
using NUnitLite;

[TestFixture]
public class Arithmetic
{
    private static int Add(int a, int b) => a+b;
    [Test, Property("okproof", "158.pass")]
    public void Pass() => Assert.That(Add(1, 2), Is.EqualTo(3));
    [Test, Property("okproof", "158.fail")]
    public void Fail() => Assert.That(Add(1, 2), Is.EqualTo(4));
    [Test, Ignore("Neutral unavailable control"), Property("okproof", "158.skip")]
    public void Skip() => Assert.That(Add(1, 2), Is.EqualTo(3));
    [Test, Property("okproof", "158.inconclusive")]
    public void Inconclusive() => Assert.Inconclusive("Neutral uncertainty control");
    [Test, Property("okproof", "158.invalid")]
    public void Invalid(int arg) => Assert.That(arg, Is.EqualTo(1));
    [TestCase(1, TestName = "Identical display"), TestCase(2, TestName = "Identical display"), Property("okproof", "158.rows")]
    public void Rows(int n) => Assert.That(Add(n,1), Is.EqualTo(n == 1 ? 2 : 99));
}
public static class Program
{
    public static int Main(string[] args) => new AutoRun().Execute(args);
}
