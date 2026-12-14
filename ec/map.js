// Map the encoder's interleaved, MSB-first stream back to RS blocks.
function createQrMap(qrcode, typeNumber, ecLevel, mask) {
    const moduleCount = typeNumber * 4 + 17;
    const pixelMap = Array(moduleCount).fill().map(() => Array(moduleCount).fill(null));

    // Get RS Blocks
    const rsBlocks = qrcode.QRRSBlock.getRSBlocks(typeNumber, qrcode.QRErrorCorrectionLevel[ecLevel]);
    let tDcCount = 0;
    let maxDcCount = 0;
    rsBlocks.forEach(b => {
        tDcCount += b.dataCount;
        maxDcCount = Math.max(maxDcCount, b.dataCount);
    });
    const dataByteBlockRow = new Array(tDcCount);
    const offsets = [];
    let dataByteOffset = 0;
    for (let r = 0; r < rsBlocks.length; r++) {
        offsets.push(dataByteOffset);
        const dc = rsBlocks[r].dataCount;
        for (let i = 0; i < dc; i++) dataByteBlockRow[dataByteOffset + i] = r;
        dataByteOffset += dc;
    }

    const ecInterleavedBlockRow = [];
    const ecInterleavedBlockCol = [];
    let maxEcCount = 0;
    rsBlocks.forEach((b) => {
        const ec = b.totalCount - b.dataCount;
        if (ec > maxEcCount) maxEcCount = ec;
    });
    for (let i = 0; i < maxEcCount; i++) {
        for (let r = 0; r < rsBlocks.length; r++) {
            const ec = rsBlocks[r].totalCount - rsBlocks[r].dataCount;
            if (i < ec) {
                ecInterleavedBlockRow.push(r);
                ecInterleavedBlockCol.push(i);
            }
        }
    }

    // Mark Reserved Function Areas (simulation)
    const markRect = (r1, c1, r2, c2) => {
        for(let r=r1; r<=r2; r++) for(let c=c1; c<=c2; c++) {
            if(r>=0 && r<moduleCount && c>=0 && c<moduleCount) pixelMap[r][c] = { type: 'func' };
        }
    };

    markRect(0,0,8,8); // Finder TL
    markRect(0, moduleCount-8, 8, moduleCount-1); // Finder TR
    markRect(moduleCount-8, 0, moduleCount-1, 8); // Finder BL

    // Alignment (Must check collision with Finders)
    if (typeNumber >= 2) {
        let positions = qrcode.QRUtil.getPatternPosition(typeNumber);
        for(let i=0; i<positions.length; i++) {
            for(let j=0; j<positions.length; j++) {
                let r = positions[i];
                let c = positions[j];
                // Checks if center (r,c) is already occupied (by Finder)
                // If occupied, skip. Else mark 5x5 region.
                if (!pixelMap[r] || !pixelMap[r][c]) {
                    markRect(r-2, c-2, r+2, c+2);
                }
            }
        }
    }

    // Timing patterns
    for(let i=0; i<moduleCount; i++) {
        // Mark Timing Vertical
        pixelMap[i][6] = { type: 'func' };
        // Mark Timing Horizontal
        pixelMap[6][i] = { type: 'func' };
    }

    // Version Info
    if (typeNumber >= 7) {
        markRect(0, moduleCount-11, 5, moduleCount-9);
        markRect(moduleCount-11, 0, moduleCount-9, 5);
    }

    const interleavedToLinear = new Array(tDcCount);
    let k = 0; // interleaved index
    for (let i = 0; i < maxDcCount; i++) {
        for (let r = 0; r < rsBlocks.length; r++) {
            if (i < rsBlocks[r].dataCount) {
                interleavedToLinear[k] = offsets[r] + i;
                k++;
            }
        }
    }

    // --- ZigZag Scan ---
    let inc = -1;
    let row = moduleCount - 1;
    let bitIndex = 7;
    let byteIndex = 0;
    const maskFunc = qrcode.QRUtil.getMaskFunction(mask);

    for (let col = moduleCount - 1; col > 0; col -= 2) {
        if (col == 6) col -= 1;
        while (true) {
            for (let c = 0; c < 2; c += 1) {
                if (pixelMap[row][col - c] === null) {
                    // Start placing Data
                    // Then EC
                    // Check if we are in Data range
                    let type = 'ec';
                    let globalBit = -1;
                    let ecInterleavedByte = -1;
                    let ecBlockRow = -1;
                    let ecBlockCol = -1;

                    if (byteIndex < tDcCount) {
                        type = 'data';
                        // Map Interleaved Byte -> Original Byte
                        const origByte = interleavedToLinear[byteIndex];
                        globalBit = origByte * 8 + (7 - bitIndex);
                    } else {
                        ecInterleavedByte = byteIndex - tDcCount;
                        ecBlockRow = ecInterleavedBlockRow[ecInterleavedByte] ?? -1;
                        ecBlockCol = ecInterleavedBlockCol[ecInterleavedByte] ?? -1;
                    }

                    pixelMap[row][col-c] = {
                        type: type,
                        globalBitIndex: globalBit,
                        maskVal: maskFunc(row, col-c) ? 1 : 0,
                        ecInterleavedByte: ecInterleavedByte,
                        ecBlockRow: ecBlockRow,
                        ecBlockCol: ecBlockCol,
                        ecBit: ecBlockCol * 8 + bitIndex
                    };

                    bitIndex -= 1;
                    if (bitIndex == -1) {
                        byteIndex += 1;
                        bitIndex = 7;
                    }
                }
            }
            row += inc;
            if (row < 0 || moduleCount <= row) {
                row -= inc;
                inc = -inc;
                break;
            }
        }
    }
    return { pixelMap, dataByteBlockRow, totalDataBits: tDcCount * 8 };
}

if (typeof module !== 'undefined') module.exports = createQrMap;
