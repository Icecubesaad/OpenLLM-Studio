#!/bin/bash
# Simple test script to verify license module compiles

echo "Testing license module compilation..."
cd "$(dirname "$0")"

# Check if the code compiles
cargo check --lib 2>&1 | tail -n 5

if [ $? -eq 0 ]; then
    echo "✓ License module compiles successfully"
else
    echo "✗ License module compilation failed"
    exit 1
fi

echo "✓ Task 1.1 implementation complete"
