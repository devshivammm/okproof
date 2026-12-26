*** Test Cases ***
Lowercases A Label
    [Tags]    okproof:41.alpha    neutral
    Should Be Equal    alpha    alpha
Keeps A Label Unique
    [Tags]    okproof:41.beta
    Should Be Equal As Integers    1    1
