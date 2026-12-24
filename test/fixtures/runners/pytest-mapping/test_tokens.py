def test_chunk_sizes():
    tokens = ["blue", "dot", "green"]
    chunks = [tokens[index:index + 2] for index in range(0, len(tokens), 2)]
    assert chunks == [["blue", "dot"], ["green"]]


def test_empty_slice():
    tokens = []
    assert tokens[:2] == []
