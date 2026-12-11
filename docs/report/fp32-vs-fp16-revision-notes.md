# FP32 vs FP16 - Revision Notes

Introduction to Large Language Models. Goal: short overview of FP32 and FP16 with notes in Markdown

## Missing from my notes

- The lecture explains the internal layout of floating‑point numbers (sign bit, mantissa, exponent). [2]
- Mixed‑precision training in PyTorch is described, including how some operations run in FP16 while others stay in FP32. [4]
- Quantization may store weights in lower precision while keeping optimizer state (e.g., momentum) in higher precision. [3]

## FP32 and FP16 overview

Floating-point 32 (FP32) uses 32 bits, i.e., 4 bytes, for each number [1].
Floating-point 16 (FP16) uses 16 bits, i.e., 2 bytes, for each number [2][7].
One source states that FP16 stores every number in 4 bytes [5]; another source says it uses 2 bytes [7].
In all floating-point formats there is a sign bit [2].

**Sources disagree on FP16 size:** Half precision (FP16) stores every number in 4 bytes. [5] but FP16 uses 16 bits (2 bytes) and is called half precision. [7]. You chose to follow [7].

## Checked: MCP hosts are the same thing as MCP servers.

**Not true.** The evidence shows that an MCP host is the AI application that users interact with, while an MCP server is a wrapper that exposes tools, resources, or APIs. They serve different roles, so MCP hosts are not the same as MCP servers. [13]

## Sources

- [1] Lecture 3: Fine-Tuning, Memory and Quantization, Fine Tuning
- [2] Lecture 3: Fine-Tuning, Memory and Quantization, Fine Tuning
- [3] Lecture 3: Fine-Tuning, Memory and Quantization, You have three forms
- [4] Lecture 3: Fine-Tuning, Memory and Quantization, You have three forms
- [5] My notes (added in this session)
- [7] Textbook: AI Engineering: Finetuning, p. 326, Numerical Representations
- [13] Web: What is the difference between an MCP host, client, and server?, nhimg.org (https://nhimg.org/faq/what-is-the-difference-between-an-mcp-host-client-and-server/)
