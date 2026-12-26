#include <gtest/gtest.h>
int Sum(int a, int b) { return a+b; }
TEST(Arithmetic, Addition) { EXPECT_EQ(Sum(1, 2), 3); }
TEST(Arithmetic, DISABLED_SecondAddition) { EXPECT_EQ(Sum(2, 3), 5); }
int main(int argc, char **argv) { ::testing::InitGoogleTest(&argc, argv); return RUN_ALL_TESTS(); }
