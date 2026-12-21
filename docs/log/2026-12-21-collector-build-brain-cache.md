# Build brain cache eligibility (#7200, review #7353)

Fleet implementer. Reproduced the short fixed prefix: 995 tokens, below the
1,024 minimum. Added footprint, relative edit and refinement examples before
the variable message. Measured 1,218 tokens for the system content alone by
applying the public o200k_base pre-tokenizer and vocabulary merge ranks to
`completion(null)`'s first message offline. No paid request or cache hit assumed.

A dependency-free test counts pre-token boundaries for the ASCII prompt. Each
piece costs at least one token because merges stay within a piece. The lower
bound went from 944 (red) to 1,167 (green); all seven focused tests passed.
