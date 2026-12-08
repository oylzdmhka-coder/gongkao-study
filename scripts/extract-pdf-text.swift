import Foundation
import PDFKit

let base = "/Users/oylzdmhka/.gemini/antigravity/scratch/gongkao-study/materials/"
let outDir = "/tmp/gongkao-pdf-txt/"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

let targets: [(String, String)] = [
  ("banyuetan300.txt", "2027半月谈政治理论预测300题/政治理论预测300题（2027）.pdf"),
  ("1300-yanyu-q.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/言语理解精选400题.pdf"),
  ("1300-yanyu-a.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/言语理解精选400题解析.pdf"),
  ("1300-panduan-q.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/判断推理精选500题.pdf"),
  ("1300-panduan-a.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/判断推理精选500题解析.pdf"),
  ("1300-shuliang-q.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/数量关系精选250题.pdf"),
  ("1300-shuliang-a.txt", "【03】27行测5000题+申论100（2027版）/行测近六年精选1300题/数量关系精选250题解析.pdf"),
  ("fb26-changshi-q.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/常识上册.pdf"),
  ("fb26-changshi-a.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/常识下册.pdf"),
  ("fb26-yanyu-q.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/言语上册.pdf"),
  ("fb26-yanyu-a.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/言语下册.pdf"),
  ("fb26-panduan-q.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/判断推理上册.pdf"),
  ("fb26-panduan-a.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/判断推理下册.pdf"),
  ("fb26-shuliang-q.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/数量上册.pdf"),
  ("fb26-shuliang-a.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/数量下册.pdf"),
  ("fb26-ziliao-q.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/资料分析上册.pdf"),
  ("fb26-ziliao-a.txt", "【03】27行测5000题+申论100（2027版）/旧版（26+25+24）/26行测5000题版本2（新增题部分）/资料分析下册.pdf"),
  ("yy2000-q.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/言语理解专项题库（2000题）/职测 行测真题——言语理解（2000题）.pdf"),
  ("yy2000-a.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/言语理解专项题库（2000题）/职测 行测真题——言语理解参考答案及解析.pdf"),
  ("leibi20-a.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027类比推理千题册/（顺序版）类比推理/类比推理2.0/类比推理顺序答案.pdf"),
  ("luoji20-q.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027逻辑判断千题册/(顺序版)逻辑判断千题册/(2.0顺序版)逻辑判断千题册/逻辑判断千题册顺序版（题目）.pdf"),
  ("luoji20-a1.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027逻辑判断千题册/(顺序版)逻辑判断千题册/(2.0顺序版)逻辑判断千题册/逻辑判断千题册顺序版（答案1）.pdf"),
  ("luoji20-a2.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027逻辑判断千题册/(顺序版)逻辑判断千题册/(2.0顺序版)逻辑判断千题册/逻辑判断千题册顺序版（答案2）.pdf"),
  ("pianduan10-a.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027片段阅读千题册/片段阅读千题册（顺序版）/片段阅读千题册顺序版1.0/片段阅读千题册顺序版答案.pdf"),
  ("yuju10-a.txt", "大部分题册在名师类，各老师合集里面⭐️⭐️/2027语句表达千题册/（1.0新增）语句表达千题册/语句表达千题册乱序版（答案）.pdf")
]

for (outName, relPath) in targets {
  let url = URL(fileURLWithPath: base + relPath)
  guard let doc = PDFDocument(url: url) else {
    fputs("FAILED: \(relPath)\n", stderr)
    continue
  }
  var buf = ""
  buf.reserveCapacity(doc.pageCount * 1200)
  for i in 0..<doc.pageCount {
    buf += "\n<<<PAGE \(i + 1)>>>\n"
    buf += doc.page(at: i)?.string ?? ""
  }
  let dest = outDir + outName
  try buf.write(toFile: dest, atomically: true, encoding: .utf8)
  print("\(outName)\t\(doc.pageCount)p\t\(buf.count) chars")
}
