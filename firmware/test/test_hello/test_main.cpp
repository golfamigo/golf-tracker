#include <unity.h>
#include "hello.h"

void setUp() {}
void tearDown() {}
void test_greeting() { TEST_ASSERT_EQUAL_STRING("Hello Golf Tracker", greeting()); }
void test_seconds_to_ms() {
    TEST_ASSERT_EQUAL_UINT(0, seconds_to_ms(0));
    TEST_ASSERT_EQUAL_UINT(2000, seconds_to_ms(2));
}
int main() {
    UNITY_BEGIN();
    RUN_TEST(test_greeting);
    RUN_TEST(test_seconds_to_ms);
    return UNITY_END();
}
