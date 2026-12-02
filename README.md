# GPT Studio

Công cụ cục bộ có giao diện dựng lại theo Phoma 1.7.4, để nhập Session JSON ChatGPT và tạo ảnh GPT Image 2. Chạy `start.cmd`, rồi mở http://127.0.0.1:3210.

## Veo 3 / Google Flow — ảnh và video

Ảnh mới từ Google Flow được xử lý bằng Gemini Watermark Remover trước khi vào thư viện, kể cả ảnh KOL Review dùng nguồn Flow. Nếu công cụ gặp lỗi, Phomax lưu ảnh gốc và báo ở mục tương ứng trong hàng đợi.

Mở **Tạo video Veo 3 → Thêm tài khoản Google**, đặt tên hồ sơ, rồi bấm **Đăng nhập / Mở Flow**. Ứng dụng mở cửa sổ Chrome riêng cho hồ sơ đó để bạn tự đăng nhập Google. Vào được Flow, quay lại bấm **Kiểm tra credit**. Có thể thêm nhiều hồ sơ, bật/tắt từng tài khoản cho hàng đợi, mở lại/đóng cửa sổ và xóa hồ sơ sau xác nhận. Google password không được nhập vào GPT Studio.

Chọn hoặc tạo **Dự án Flow**, chọn **Tài khoản sử dụng**, rồi chọn ảnh hoặc video. Mỗi ô là một prompt độc lập có thể dài nhiều đoạn; **Thêm prompt** để chạy tuần tự, tối đa 50 prompt. Ảnh hỗ trợ văn bản hoặc ảnh tham chiếu, 1–4 kết quả mỗi prompt. Video hỗ trợ văn bản, ảnh tham chiếu hoặc ảnh đầu/cuối. Có thể chọn tệp, kéo thả hoặc Ctrl+V để thêm ảnh. Model, tỷ lệ, thời lượng và số ảnh tối đa lấy từ catalog CLI; khả năng thực tế còn phụ thuộc giao diện/quyền của tài khoản Flow. Để thời lượng **Mặc định trên Flow** nếu tài khoản không có điều khiển thời lượng.

Kết quả được tải về máy, sắp mới nhất trước, có xem trước, tải về, copy prompt, copy ảnh và xóa từng kết quả hoặc cả dự án. Dự án Flow tách riêng dự án ảnh GPT: `.data/flow/projects.json`, `output/flow/`. Lịch sử tác vụ ở `.data/flow/jobs/`; tải lại trang vẫn xem được trạng thái đã lưu. Đợt thành công được dọn tệp tải tạm sau khi lưu kết quả; đợt lỗi giữ tệp tạm để tránh mất kết quả chưa xác định. Xóa dự án cũng xóa lịch sử và tệp tạm của dự án đó. Khi dừng/máy chủ khởi động lại hoặc kết quả chưa rõ, ứng dụng không tự gửi lại; yêu cầu đã gửi có thể vẫn xử lý và tính credit trên Flow.

Bấm biểu tượng **QR** cạnh nút USB trên thẻ video để gửi qua mạng nội bộ. Mở camera điện thoại, quét mã rồi tải tệp MP4. Nếu máy có nhiều mạng, chọn mạng điện thoại đang kết nối. Mã có hiệu lực 10 phút và được thay khi tạo mã mới. Phomax dùng cổng TCP 3211 để gửi video qua QR.

Trong mục **Tài khoản sử dụng**, chọn **Tự chuyển tài khoản** để dùng các hồ sơ đã đăng nhập, đang bật, không trùng email và đang rảnh. Các hồ sơ được dùng lần lượt từ trên xuống theo thứ tự trong danh sách, rồi quay về đầu. App lưu vị trí để đợt sau tiếp tục từ hồ sơ kế tiếp, kể cả khi khởi động lại. Hồ sơ vừa xác nhận 0 credit được bỏ qua và trở lại đúng vị trí trong vòng sau khi Flow làm mới credit. Phomax thử tài khoản kế tiếp khi CLI xác nhận chưa tính credit và lỗi thuộc nhóm có thể chuyển tài khoản. Nếu trạng thái gửi hoặc tính credit chưa rõ, đợt tạo dừng để tránh gửi trùng. Prompt và ảnh tham chiếu được giữ nguyên qua từng lần thử. Kết quả lưu kèm tài khoản tạo ra.

Khi Flow từ chối tạo vì thiếu credit hoặc chạm hạn mức trước khi nhận lượt tạo, Studio đánh dấu tài khoản **Đang nghỉ** đến giờ làm mới đã lưu. Khi đến lượt sau mốc này, Studio gửi yêu cầu tạo ngay. Nếu chưa có giờ làm mới còn hiệu lực, tài khoản chỉ bị bỏ qua trong đợt hiện tại. Hai hồ sơ trùng email dùng chung thời gian chờ. Hết toàn bộ tài khoản thì đợt dừng. Giao diện giữ lịch sử từng lần thử sau khi tải trang. Chế độ chọn một tài khoản vẫn chỉ dùng tài khoản đó.

Với `FlowAppError` mã 31, khi CLI xác nhận chưa tính credit và chưa có mã tác vụ hay kết quả, Phomax tắt tài khoản khỏi hàng đợi. Chế độ **Tự chuyển tài khoản** tiếp tục bằng tài khoản khả dụng kế tiếp. Có thể bật lại tài khoản trong **Tài khoản → Google Flow**.

Tích hợp [gflow-cli](https://github.com/ffroliva/gflow-cli) MIT, ghim bản **0.110.0**, nguồn `eb72812635f8ced99b17396363ba9f2f1ae3644d`. Runtime Python riêng ở `../tools/gflow-runtime-0.110.0/`; Playwright 1.65.2 và Chromium tương thích ở `../tools/playwright-browsers/`. Không thay Python toàn máy. `scripts/gflow-worker.py` nhận JSON qua stdin để giữ prompt tiếng Việt dài, tránh giới hạn argv Windows. CLI được đặt `GFLOW_CLI_HOME=.data/flow`, telemetry/update check tắt, credit đọc trong trình duyệt. Metadata tài khoản ở `.data/flow/accounts.json`; phiên Google trong `.data/flow/profiles/<UUID>/`, có junction `.data/flow/profile_<UUID>` để CLI dùng lại đúng hồ sơ cũ. Không đọc hồ sơ Chrome cá nhân hoặc phiên Phoma gốc. Cookie/token không được chuyển ra API giao diện; stdout/stderr CLI không được ghi vào log ứng dụng.

Credit lấy bằng `gflow credits user` của chính hồ sơ đã chọn. **Chưa đọc được** khác **0 credit**; số tổng chỉ tính tài khoản đã kiểm tra trong 5 phút, có email, bật sử dụng và còn credit. Sau mỗi đợt tạo, số credit cũ được đánh dấu cần kiểm tra lại. Hai hồ sơ trùng email không cộng hai lần. Không trừ credit ước lượng trên giao diện; số thực do Flow xác định.

Khi Flow trả giờ làm mới credit, Studio lưu mốc đó cùng số dư và hiện dưới từng tài khoản theo giờ trình duyệt. Mốc đã qua được ghi chú cho đến lần kiểm tra tiếp theo.

Tiến trình video: worker đọc phần trăm đang hiển thị trong `flow-video-tile flow-pending-tile .loading-percentage` (hoặc progressbar có ARIA trong cùng thẻ) trên đúng Flow project của lượt tạo. Giao diện hiện `Flow N%` cho video đang chạy, gồm cả KOL Review; không tự tính phần trăm theo thời gian. Khi không có số, có nhiều thẻ không phân biệt được hoặc selector đổi, app trở lại trạng thái đang xử lý. `100%` trên Flow chưa có nghĩa là app đã tải và lưu xong video. Bộ đọc chỉ chuyển số 0–100 hoặc trạng thái chưa rõ qua stderr; không chuyển nội dung trang/cookie/token. Adapter nằm trong `scripts/gflow_progress.py`, áp dụng cho luồng tạo video qua trình duyệt của worker gflow 0.110.0, không sửa thư viện cài đặt. Kiểm tra offline: `node --test test/flow-progress.test.js` và `node scripts/check-flow-progress-ui.mjs`. Selector có bằng chứng khảo sát trong repo ngày 15/09/2026; bản tích hợp này chưa xác nhận bằng một lượt tạo video Google thật.

Kiểm tra: `node --test`, `node scripts/check-gflow-runtime.mjs`, `node scripts/check-flow-ui.mjs`, cùng các bài hồi quy GPT/Chat Bot. Runtime thật và catalog đã kiểm tra; gửi/tải ảnh/video kiểm tra bằng fixture cô lập. Chưa xác nhận tạo media bằng credit Google thật trên máy này. Xác minh Google phải do người dùng hoàn tất trong cửa sổ đăng nhập.

Phân tích bằng REA cho thấy Phoma có profile riêng từng tài khoản, kiểm tra credit, đặt giữ credit khi chạy, chọn tài khoản, tạo Flow project, upload ảnh, gửi/poll video và tải MP4. Một số hàm dựng payload/giải mã response gọi `phoma_core.node`; chúng chưa được khôi phục hoặc kiểm chứng. Bằng chứng cùng offset nguồn: `../analysis/phoma-flow-reconstruction.json`, bundle `../analysis/rea-phoma-flow-evidence/`. Đây là phân tích tĩnh, không phải quan sát một video chạy thật trên Phoma. `node --test`, `node scripts/check-flow-ui.mjs` và `node scripts/check-flow-browser.mjs` kiểm tra metadata/credit, giao diện giả lập và Chrome profile cô lập; chưa đăng nhập Google thật hoặc tiêu credit tạo video.

## Upscale video 1080p

Chọn video gốc trong thư viện Flow rồi bấm **Upscale 1080p**. Bộ lọc **Tông lạnh** giảm nhiễu nhẹ, giảm ám vàng và làm rõ chi tiết qua tương phản cục bộ và CAS. Mặc định là CAS **0.65**, tương phản **1.085**, bão hòa **1.105** và độ sáng **0**. Nút **Đặt lại mặc định** áp dụng các thông số này. Các thông số đã tự chỉnh được giữ khi nâng cấp.

Xuất H.264 bằng preset `slow`, CRF 15, giữ âm thanh và tạo kết quả riêng, giữ nguyên video gốc. Cần FFmpeg/ffprobe trong PATH; chế độ này ưu tiên chất lượng nên có thể xử lý lâu hơn. Đây là tăng cường hình ảnh bằng bộ lọc, không tái tạo chi tiết đã mất hoặc tự khớp màu chính xác với ảnh tham chiếu. File video hỏng sẽ báo lỗi.

Kiểm tra bằng video thật và bảng màu: `node --test test/flow-generation.test.js`. Kiểm tra riêng giao diện, chuyển đổi cài đặt cũ và xác nhận hoàn tất: `node scripts/check-upscale-ui.mjs` (Chrome headless với profile tạm riêng).

## KOL Review

Mở **KOL Review**, dán hoặc tải ảnh tham chiếu, nhập mô tả và giá rồi chọn mẫu. Bấm **Tạo 7 ảnh** để xếp lượt viết prompt ảnh. Prompt viết xong sẽ chuyển sang hàng chờ tạo ảnh. Khi đủ ảnh, bộ dừng để bạn xem và chỉnh. Bấm **Tiếp theo** để xếp lượt viết 3 prompt video. Viết xong, bộ tự chuyển sang hàng chờ tạo video và chạy khi Flow rảnh. Hai bước viết dùng chung một luồng và có thể chạy trong lúc bộ khác đang tạo ảnh hoặc video. Khung **Cài đặt chung ảnh và video** nằm trên cả ba tab. Tỷ lệ, thời lượng, model, độ phân giải và tài khoản Flow trong khung là mặc định cho bộ mới và thao tác tạo video thủ công. Khi tiếp tục một bộ đã soạn, app dùng lại thông số của kịch bản đã lưu và lấy tài khoản Flow từ cài đặt chung. Cấu hình ban đầu ưu tiên tỷ lệ 9:16 và model có thời lượng 10 giây.

Nút **Thư viện ảnh KOL** ở thanh điều hướng cho phép tải nhiều ảnh lên máy. Trong **Thông tin sản phẩm**, bấm trực tiếp vào ảnh xem trước hoặc chọn **Không dùng ảnh KOL**. Ảnh được chọn có viền và dấu chọn. Khi bắt đầu tạo, dự án sao chép ảnh đã chọn để dùng cho ảnh số 1 và các lần tạo lại ảnh đó. Trang phục KOL phù hợp với sản phẩm, cách sử dụng và bối cảnh của ảnh. Tùy chọn Tết áp dụng cho phần trang trí nền. Các cảnh trám 2–7 dùng ảnh sản phẩm và làm theo hướng dẫn riêng.

Ứng dụng viết và kiểm tra 7 prompt ảnh trước khi tạo ảnh. Khi đủ ảnh, ứng dụng dùng chính các ảnh kết quả để viết 3 prompt video. Mỗi ảnh trám được dựng như một ảnh quảng cáo tĩnh theo mục đích riêng của cảnh. Prompt video ghi đúng ảnh mở và chỉ dẫn giữ sản phẩm, rồi mô tả diễn biến của cảnh. Ba video lần lượt nhận ảnh 1–2–3, 1–4–5 và 1–6–7. Mỗi prompt có timecode cho bốn cảnh theo tỷ lệ 2–3–2–3. Hai cảnh trám có chỉ dẫn camera và lấy nét riêng. Cảnh trám đầu dẫn mắt sớm. Cảnh trám cuối cho thấy kết quả thao tác hoặc chốt một chi tiết khác. Mỗi cảnh có 1–2 VFX ánh sáng chuyển động hoặc đổi độ sáng theo cú máy, chuyển nét hay thao tác. Trên bộ đã có đủ ảnh và prompt, nút **Viết lại 3 prompt video** dùng lại ảnh để soạn phần hình ảnh và điền lại lời thoại Video 1 và 3. Video 1 giữ nguyên phần cố định của mẫu đã chọn. Phomax lấy trần của mẫu trừ số từ cố định để tính phần Luna có thể điền. Trần là 55 từ cho mẫu 3 và 9, và 50 từ cho các mẫu còn lại. Với mẫu 15 ở clip 10 giây, Phomax yêu cầu đúng 50 từ và kiểm tra lại ô biến trước khi lưu. Lời thoại Video 3 dài 10 giây phải có đúng 47 từ đếm theo khoảng trắng, tính cả cụm chốt. Ứng dụng có một lượt sửa lời thoại nếu bản đầu sai số từ và kiểm tra lại trước khi gửi Flow. Với thời lượng khác, mục tiêu điều chỉnh theo số giây. Nút này chỉ soạn prompt. Quản lý kết nối Codex, ChatGPT và Google Flow trong **Tài khoản**. Mục **Hướng dẫn và mẫu** trong KOL Review chứa Master, hướng dẫn viết prompt ảnh và 15 mẫu lời thoại. Lần đầu mở, tab đọc bộ hướng dẫn từ cấu hình Kịch bản bán hàng đã lưu trên máy.

Tab hiển thị tiến độ và kết quả của từng bộ. Khi bộ đang dừng, bạn có thể lưu yêu cầu chỉnh ảnh trong lúc bộ khác đang chạy. Bấm **Tiếp tục** để xếp lượt viết lại prompt ảnh, sau đó bộ đợi luồng ảnh rảnh để tạo ảnh mới. Chỉnh xong, bộ dừng để bạn xem. Bấm **Tiếp theo** khi đã duyệt ảnh. **Tạo lại** chỉ chạy mục được chọn. Mỗi bộ giữ bản hướng dẫn, mẫu và cài đặt đã dùng. Bộ ảnh cũ đủ 7 ảnh có thể chọn thêm mẫu và tạo 3 video trong cùng tab.

Luồng tự động, tab **Tạo ảnh GPT** của KOL Review và nút **Tạo lại ảnh** đều lấy ảnh sản phẩm theo dòng **Ảnh tham chiếu bắt buộc** trong mục B. Khi sửa prompt, dùng số ghi trên ảnh nguồn. Có thể viết `ẢNH 3 và 2` hoặc `ẢNH 3–5`. Ảnh KOL được đính kèm cuối danh sách của cảnh 1.

Kiểm tra việc ghép ảnh bằng `node --test --test-isolation=none test/kol-image-references.test.js`. Bài kiểm tra dùng dữ liệu và phản hồi tạo ảnh giả lập.

## Tạo ảnh GPT

1. Đăng nhập ChatGPT trong trình duyệt bạn đang dùng.
2. Vào **Tài khoản → Thêm tài khoản**. Mở https://chatgpt.com/api/auth/session trong cùng trình duyệt, sao chép JSON và dán vào hộp thoại. Không gửi JSON này qua chat.
3. Đặt tên nếu muốn, bấm **Thêm tài khoản**, rồi **Cập nhật trạng thái** để kiểm tra phiên.
4. Trong **Tạo ảnh GPT**, bấm **Tạo dự án**, đặt tên rồi chọn dự án ở thanh bên. **Dự án mặc định** giữ toàn bộ ảnh đã có từ các phiên bản trước. Mỗi ô **Prompt** tạo một ảnh, giữ nguyên các đoạn và dòng xuống trong ô. Dùng **Thêm prompt** để tạo thêm ô, nút × để bỏ ô; ô trống không được gửi. **Xem trước** hiển thị danh sách trước khi gửi. Không cần chọn model trên giao diện.
5. Khung **Ảnh tham chiếu** lúc trống hiển thị hướng dẫn Ctrl+V và nút **Chọn ảnh**. Dán hoặc chọn ảnh sẽ chuyển sang phần xem trước: một ảnh chiếm chiều ngang khung, nhiều ảnh thành lưới hai cột; nút **Thêm ảnh** nằm gọn trên thanh tiêu đề. Bỏ ảnh cuối sẽ trở lại khung trống. Ctrl+V và kéo thả hoạt động ở cả hai trạng thái, không cần nút dán hay ô nhập văn bản bên trong. **Dùng chung** gửi toàn bộ ảnh đã chọn cho mỗi prompt; **Ghép 1:1** ghép ảnh và prompt theo thứ tự, yêu cầu số lượng bằng nhau. Có thể bỏ từng ảnh bằng nút ×.
6. Mở **Cài đặt tạo ảnh** nếu muốn đổi tỷ lệ, rồi bấm **Tạo N prompt**. Ảnh hiện trong thư viện của dự án đang chọn, luôn **mới nhất trước** theo thời gian lưu tệp, không theo tên UUID hay ảnh đang xem. Bấm vào ảnh để xem lớn hoặc bấm biểu tượng tải ảnh.

Danh sách dự án lưu bền vững ở `.data/projects.json`. Ảnh mới của mỗi dự án lưu riêng trong `output/<mã-dự-án>/`; ảnh cũ ở `output/` được giữ nguyên và thuộc **Dự án mặc định**. Tải, sao chép, xóa và chọn tất cả chỉ áp dụng cho thư viện của dự án đang mở. Trong cùng tab, đổi dự án rồi quay lại sẽ giữ ô prompt, tỷ lệ và ảnh tham chiếu đang chọn; các bản nháp này chưa lưu qua lần tải lại trang. Có thể xem dự án khác trong lúc hàng đợi chạy; ảnh vẫn lưu vào dự án đã gửi yêu cầu.

Bấm biểu tượng thùng rác cạnh tên dự án để **xóa dự án cùng toàn bộ ảnh trên máy**. Hộp xác nhận hiển thị tên và số ảnh; bấm Hủy để giữ nguyên. Nếu xóa dự án đang mở, ứng dụng chuyển về **Dự án mặc định**. Không thể hoàn tác trong ứng dụng, không xóa ảnh trên ChatGPT. Dự án mặc định không có nút xóa; dùng Chọn tất cả → Xóa đã chọn để dọn ảnh bên trong. Cần đợi tác vụ hiện tại hoàn tất hoặc dừng tạo ảnh trước khi xóa dự án.

Mỗi đợt tối đa 50 ô prompt, mỗi prompt 100.000 ký tự, tổng 500.000 ký tự; dịch vụ có thể giới hạn độ dài thấp hơn. Chọn tối đa 8 ảnh PNG/JPEG/WebP, 10 MB mỗi ảnh, tổng 20 MB. Ảnh tham chiếu nằm trong bộ nhớ và chỉ được gửi tới ChatGPT khi bấm tạo ảnh; không lưu ảnh tham chiếu vào thư viện hay localStorage. Tải lại trang sẽ cần chọn lại ảnh cho đợt tạo mới.

Mỗi ảnh kết quả có nút **Sao chép ảnh**, **Tải ảnh** và **Xóa ảnh**. Cũng có nút sao chép trong cửa sổ xem lớn. Có thể dán ảnh đã sao chép vào vùng tham chiếu hoặc ứng dụng khác; khi trình duyệt chặn clipboard, dùng nhấp phải vào ảnh để sao chép hoặc cấp quyền clipboard cho trang cục bộ. Tệp tải về giữ nguyên ảnh dịch vụ trả; clipboard dùng PNG để tương thích trình duyệt.

Đánh dấu các ảnh hoặc **Chọn tất cả**, sau đó **Xóa đã chọn** để dọn nhiều ảnh. Cần xác nhận trước khi xóa. Xóa sẽ gỡ ảnh khỏi thư viện và xóa tệp trong `output/`, không xóa ảnh trên ChatGPT; ứng dụng không có thùng rác hay hoàn tác thao tác này.

Máy chủ xử lý từng prompt lần lượt và hiển thị tiến độ riêng. Đóng tab không dừng hàng đợi; mở lại cùng trình duyệt sẽ đọc tiếp tiến độ qua mã tác vụ đã lưu, không tự gửi lại yêu cầu. Khi có lỗi, đợt tạo dừng và các prompt chưa gửi được đánh dấu **Chưa gửi**; ảnh đã xong vẫn giữ lại. Khởi động lại máy chủ sẽ mất tiến độ đang chạy trong bộ nhớ, nhưng giữ các ảnh đã lưu.

Ứng dụng gọi HTTP trực tiếp bằng access token đã nhập, không mở Chrome hay yêu cầu đăng nhập lần nữa. Node portable ở `../tools/node-v24.22.1-win-x64` không thay Node hệ thống. Cần Windows để mã hóa phiên bằng DPAPI; Chrome chỉ phục vụ bài kiểm tra giao diện khi phát triển.

Phiên được mã hóa tại `.data/session.dpapi`, gắn với tài khoản Windows hiện tại. Không lưu token vào localStorage, mã nguồn hoặc log. Token chỉ được gửi tới `chatgpt.com`; tải ảnh từ CDN không kèm token. **Xóa tài khoản** có bước xác nhận và chỉ xóa bản lưu trong ứng dụng, không thu hồi phiên phía ChatGPT hoặc xóa ảnh. Khi phiên hết hạn, dùng **Cập nhật thông tin** để nhập Session JSON mới.

Để dừng máy chủ, tìm tiến trình `node ...gpt-studio/src/server.js` trong Task Manager, hoặc chạy `node src/server.js` trong terminal rồi nhấn Ctrl+C. Tắt tab trình duyệt không dừng máy chủ. **Dừng đợt tạo ảnh** ngăn gửi các prompt tiếp theo và dừng chờ trên máy; yêu cầu đã gửi có thể vẫn tiếp tục trên ChatGPT. Ứng dụng không tự gửi lại yêu cầu tạo ảnh.

## Giao thức và bằng chứng

Đã dùng REA phân tích renderer trích từ `app.asar` của bộ cài Phoma gốc. Bằng chứng: `../analysis/rea-phoma-ui-summary.json`, `../analysis/rea-phoma-ui-evidence`, bảng băm tài nguyên `../analysis/phoma-ui-inventory.json`. Màu, bố cục thanh bên 256 px, đầu trang 56 px, cột nhập bên trái/thư viện bên phải và hộp thoại tài khoản theo giao diện gốc; logo, biểu tượng GPT và font Inter lấy từ gói gốc. Ảnh đối chiếu ở `../analysis/phoma-ui-reference/` chỉ chạy renderer cô lập bằng dữ liệu giả, chặn mọi yêu cầu mạng ngoài máy. Không chạy native core hoặc hệ thống bản quyền của Phoma.

Tham khảo giao thức Codex Images của [ilab-conjure](https://github.com/kadevin/ilab-conjure/blob/996b514dba9e3bf19188fe7282987b88c1e7a027/codex_image/codex_images_client.py): `POST https://chatgpt.com/backend-api/codex/images/generations` khi không có ảnh tham chiếu, hoặc `/backend-api/codex/images/edits` với JSON `images:[{image_url:"data:image/...;base64,..."}]` khi có ảnh. Bearer token, account ID lấy từ JWT, ảnh trả trong `data[].b64_json` hoặc URL. Mã Node được triển khai độc lập theo giao thức này.

Đã dùng chính access token từ Session JSON lưu trong ứng dụng để gọi danh sách model (HTTP 200), tạo ảnh và lưu PNG thành công. Đã kiểm chứng trọn luồng qua API GPT Studio: kiểm tra phiên, tạo job, nhận ảnh và lưu vào thư viện, không đăng nhập thêm trong trình duyệt. Chi tiết kiểm chứng không chứa thông tin xác thực nằm ở `../analysis/gpt-reconstruction.json`. Phân tích REA của Phoma gốc được giữ ở `../analysis/rea-summary-verified.json` và `../analysis/rea-phoma-gpt-verified/`; luồng hội thoại web cũ đã được thay thế.

Đã kiểm chứng một yêu cầu thật có ảnh tham chiếu qua API hàng đợi của ứng dụng: endpoint `images/edits` trả ảnh thành công, đổi vòng tròn xanh dương trong ảnh đầu vào thành xanh lá. Bằng chứng không chứa phiên đăng nhập ở `../analysis/reference-live-check.json`. Các kiểm thử nhiều prompt, ghép ảnh, lỗi và hủy dùng dữ liệu giả để tránh tiêu tốn thêm lượt ảnh.

Đây là endpoint nội bộ ChatGPT/Codex, không phải API công khai được bảo đảm ổn định. Khả năng dùng token web với endpoint này đã được kiểm tra trên phiên hiện tại; phiên hoặc tài khoản khác có thể có quyền khác. Ứng dụng không đọc hoặc sửa tệp đăng nhập Codex của máy. Tỷ lệ/kích thước được gửi theo yêu cầu, kết quả cuối do dịch vụ quyết định.

Phạm vi hiện tại: một tài khoản, tạo/chọn/xóa nhiều dự án có thư viện riêng, hàng đợi nhiều ô prompt dài chạy lần lượt, ảnh tham chiếu dùng chung hoặc ghép 1:1; có giao diện sáng/tối, xem dạng lưới/danh sách, xem lớn, sao chép/dán ảnh, tải ảnh và xóa một/nhiều ảnh. Các mục ngoài GPT trên thanh bên bị vô hiệu hóa. Chưa dựng đổi tên dự án, ghép ảnh tùy chỉnh theo từng prompt hay chạy nhiều yêu cầu song song. Giao thức phía máy chủ vẫn dùng GPT Image 2 qua Codex Images đã kiểm chứng, không thay sang điều khiển phiên hội thoại trên trang ChatGPT.

## Kiểm thử

`node --test` kiểm tra lưu phiên, header xác thực, prompt dài giữ nguyên đoạn, giao thức ảnh, tải/xóa ảnh, lỗi và API cục bộ bằng phản hồi giả lập, không gọi OpenAI. `node scripts/check-ui.mjs` kiểm tra giao diện bằng Chrome với dữ liệu giả, gồm sao chép/dán ảnh qua clipboard giả cô lập, từ chối quyền clipboard và xóa tệp giả. Không đọc hoặc ghi clipboard thật trong bài kiểm thử. `puppeteer-core` chỉ là thư viện phát triển cho kiểm tra giao diện; máy chủ chạy bằng thư viện chuẩn Node.
