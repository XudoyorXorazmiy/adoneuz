// Apple Vision: rasmdagi eng katta yuzni topadi, sifatini o'lchaydi va yuz atrofidan 480×480 JPEG kesadi.
// Ishlatish: facecrop kirish.jpg chiqish.jpg  → stdout: "<sifat 0..1>" (yuz topilmasa — "0", fayl yozilmaydi)
import Foundation
import Vision
import CoreImage
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
      let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { print("0"); exit(0) }
let req = VNDetectFaceCaptureQualityRequest()
let handler = VNImageRequestHandler(cgImage: img, options: [:])
try? handler.perform([req])
guard let face = (req.results ?? []).max(by: { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }) else { print("0"); exit(0) }
let W = CGFloat(img.width), H = CGFloat(img.height)
let bb = face.boundingBox // normallashgan, chap-past burchak
let cx = bb.midX * W, cy = (1 - bb.midY) * H
let side = min(max(bb.width * W, bb.height * H) * 2.0, min(W, H))
var r = CGRect(x: cx - side / 2, y: cy - side / 2, width: side, height: side)
r.origin.x = max(0, min(r.origin.x, W - side)); r.origin.y = max(0, min(r.origin.y, H - side))
guard let crop = img.cropping(to: r.integral) else { print("0"); exit(0) }
let ctx = CIContext()
var ci = CIImage(cgImage: crop)
let scale = 480 / CGFloat(crop.width)
ci = ci.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
guard let out = ctx.createCGImage(ci, from: ci.extent),
      let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: args[2]) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { print("0"); exit(0) }
CGImageDestinationAddImage(dest, out, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
CGImageDestinationFinalize(dest)
print(String(format: "%.3f", face.faceCaptureQuality ?? 0.01))
