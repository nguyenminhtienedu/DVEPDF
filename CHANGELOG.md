# Nhật ký cập nhật DVE-PDF

## v1.0.6

- **Nâng cấp cơ chế tự động cập nhật — chỉ tải phần thay đổi (Delta Update):**
  - Sử dụng `.blockmap` và tải theo phân đoạn (`HTTP Range 206`), chỉ tải phần thay đổi (~20–35 MB thay vì tải lại toàn bộ ~145 MB) và vẫn kiểm tra an toàn SHA-256 toàn tệp trước khi cài đè.
  - Hiển thị rõ dung lượng thực tế đang tải (MB) ngay trên thanh tiến trình cập nhật.
  - *(Từ bản v1.0.6 trở đi, các bản cập nhật kế tiếp sẽ tự động áp dụng tải phần thay đổi siêu nhẹ.)*

## v1.0.5

- **Bổ sung thanh chế độ xem kiểu Word ở góc dưới bên phải** (hoạt động trên cả **Đọc PDF** và **Ký & Ý kiến PDF**):
  - **Chế độ đọc (Read Mode):** ẩn thanh bên và các thanh công cụ phía trên để đọc tập trung, tự động căn trang sách 2 trang hoặc vừa khít khung, kèm nút mũi tên lật trang hai bên và phím `Esc` thoát nhanh.
  - Chuyển nhanh giữa **Bố cục trang (Một trang)**, **Xem hai trang song song**, **Xem trọn từng trang** và **Trình chiếu toàn màn hình**.
  - Thêm chỉ báo số trang và **thanh trượt thu phóng nhanh** (`25%–300%`) kèm nút chuyển nhanh `Vừa chiều rộng / Vừa trang / 100%`.
- **Tắt gạch chân đỏ kiểm tra chính tả** trong khung **Thêm ý kiến** và toàn bộ ô nhập tiếng Việt trên ứng dụng Desktop.

## v1.0.4

- **Nâng cấp hiệu năng và độ chính xác bộ công cụ chuyển đổi (PDF ↔ Word, Excel, CSV, Text):**
  - Tự động nhận diện từng trang PDF (tệp xuất từ Word/WPS, lỗi bảng mã font tiếng Việt, bản scan/ảnh hoặc tài liệu hỗn hợp) để chọn phương án chuyển đổi tối ưu nhất.
  - Khôi phục trực tiếp dấu tiếng Việt và khoảng trắng chuẩn từ phông hệ thống cho PDF xuất từ Word/WPS, giữ nguyên bố cục và chạy nhanh hơn nhiều lần so với OCR.
  - Tự động chạy OCR tiếng Việt cho các trang scan/ảnh (kèm dựng lại khung bảng cho Word/Excel/CSV) và giữ nguyên chữ ký viết tay/ghi chú trên trang văn bản.
  - Sửa lỗi xuất bảng Excel/CSV (hỗ trợ bảng không kẻ khung, ô gộp, tên sheet hợp lệ, mã hóa UTF-8 BOM cho tiếng Việt) và hỗ trợ phông tiếng Việt đầy đủ khi chuyển CSV sang PDF.

## v1.0.3

- Cập nhật và cải thiện độ ổn định liên quan đến dịch vụ in tài liệu.

## v1.0.2

### Điểm mới nổi bật
- **Phát hành chính thức cho macOS:** bổ sung bộ cài `.dmg` cho cả Mac chip Apple Silicon (M1/M2/M3/M4 – `arm64`) và Mac chip Intel (`x64`), bên cạnh Windows và Linux.
- **Tự động kiểm tra và cập nhật (Auto Update):** kiểm tra ngầm mỗi ngày 1 lần, hiển thị thông báo số đỏ ở menu **Trợ giúp** / thanh trạng thái và popup nhỏ gọn ở góc màn hình kèm nội dung cập nhật; trên Windows (`Setup.exe`), bấm **Cập nhật ngay** để tự tải, kiểm tra an toàn và cài đè mà không cần gỡ bản cũ.
- **Nâng cấp hộp thoại In tài liệu:** bổ sung nút **Thuộc tính…** mở cài đặt gốc của driver máy in, **thu phóng vùng xem trước** (`Vừa khung`, `50%–300%`, `Ctrl + cuộn chuột`), in theo bộ (`Collate`), tập trang chẵn/lẻ, đảo thứ tự trang, in nhiều trang/tờ (`2–16`), in sách (`Booklet`) và sửa lỗi cửa sổ phóng to khi chuyển trang.
- **Đánh số trang vị trí tùy chọn:** hỗ trợ bấm/kéo trực tiếp trên trang xem trước hoặc nhập tọa độ `X/Y (%)` và dịch lề ngang/dọc theo `mm` cho các văn bản canh lề chưa chuẩn; sắp xếp lại bố cục 3 nhóm cân đối, thu gọn vùng kéo-thả sau khi nạp PDF, thêm nút **Đổi tệp** nhanh và đồng bộ mã màu hex.
- **Ghép PDF kèm ảnh:** cho phép chọn và kéo-thả trực tiếp tệp ảnh (`PNG`, `JPG/JPEG`, `WebP`, `BMP`, `GIF`, `SVG`) cùng tệp PDF.
- **Biểu tượng mới:** cập nhật icon **DVE-PDF** màu đỏ mới sắc nét trên mọi kích thước.

---

### Hướng dẫn cài đặt

#### 💻 Windows (10 / 11 – 64-bit)
1. Tải tệp **`DVE-PDF-1.0.2-Windows-x64-Setup.exe`**.
2. Chạy cài đặt trực tiếp (nếu đang có bản cũ, chỉ cần đóng app và **cài đè**, không cần gỡ — mọi cài đặt và chữ ký đã lưu đều được giữ nguyên).
3. Nếu Windows hiện cảnh báo SmartScreen (*Windows protected your PC*), bấm **More info → Run anyway**.

#### 🍎 macOS (Apple Silicon & Intel)
1. Chọn đúng bộ cài cho máy Mac của bạn:
   - Máy Mac chip **M1 / M2 / M3 / M4**: tải **`DVE-PDF-1.0.2-macOS-arm64.dmg`**
   - Máy Mac chip **Intel**: tải **`DVE-PDF-1.0.2-macOS-x64.dmg`**
2. Mở tệp `.dmg`, kéo biểu tượng **DVE-PDF** vào thư mục **Applications**.
3. **Lần mở đầu tiên** (do ứng dụng chưa ký chứng chỉ Apple Developer), không bấm đúp trực tiếp mà hãy **chuột phải (hoặc giữ Control + click) vào DVE-PDF → chọn Open → Open**.  
   *(Nếu macOS báo tệp bị chặn/hỏng, mở **Terminal** và chạy 1 dòng lệnh sau rồi mở lại bình thường:)*
   ```bash
   xattr -cr /Applications/DVE-PDF.app
   ```

## v1.0.1

- Cập nhật biểu tượng ứng dụng **DVE-PDF** màu đỏ mới và nâng phiên bản lên `1.0.1`.
- Mở rộng hộp thoại **In tài liệu**: thêm nút **Thuộc tính…** mở cài đặt gốc của máy in, in theo bộ (`Collate`), tập trang chẵn/lẻ, đảo thứ tự trang, in nhiều trang/tờ (`2–16`), in sách (`Booklet`), tùy chỉnh tỉ lệ (`10–400%`) và ẩn/gộp ghi chú.
- Bổ sung thanh **thu phóng vùng Xem trước** (`Vừa khung`, `50%–300%`, `Ctrl + cuộn chuột`) và sửa lỗi cửa sổ tự phóng to khi bấm chuyển trang.
- Sửa chức năng **Ghép PDF** để cho phép chọn và kéo-thả trực tiếp các tệp ảnh (`PNG`, `JPG/JPEG`, `WebP`, `BMP`, `GIF`, `SVG`).
- Nâng cấp **Đánh số trang**: bổ sung vị trí tùy chọn (bấm/kéo trực tiếp trên trang xem trước hoặc nhập tọa độ `X/Y %`) và tinh chỉnh dịch lề ngang/dọc theo `mm` cho văn bản canh lề không chuẩn.
- Bổ sung cơ chế **tự động kiểm tra và cập nhật** trực tiếp qua popup gọn ở góc màn hình kèm ghi chú phiên bản mới.
