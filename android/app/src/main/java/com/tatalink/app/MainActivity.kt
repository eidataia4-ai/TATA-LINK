package com.tatalink.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.os.Bundle
import android.graphics.Color
import android.graphics.Typeface
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val executor = Executors.newSingleThreadExecutor()
    private val prefs by lazy { getSharedPreferences("tata_link_private", MODE_PRIVATE) }
    private lateinit var root: LinearLayout
    private lateinit var urlInput: EditText
    private lateinit var nameInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var statusText: TextView
    private lateinit var devicesText: TextView
    private lateinit var pairButton: Button
    private lateinit var refreshButton: Button
    private lateinit var unpairButton: Button
    private lateinit var peerIdInput: EditText
    private lateinit var sessionText: TextView
    private lateinit var incomingRequestButton: Button
    private var incomingRequestId: String? = null
    private var activeRequestId: String? = null
    private var selectedFileUri: Uri? = null
    private var pendingUploadTransferId: String? = null
    private var incomingTransferId: String? = null
    private var incomingFileName: String = "received-file"
    private val navy = Color.rgb(8, 19, 33)
    private val panel = Color.rgb(16, 34, 56)
    private val white = Color.rgb(234, 242, 255)
    private val muted = Color.rgb(180, 201, 220)
    private val accent = Color.rgb(39, 174, 130)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        buildUi()
        if (prefs.getString("token", null) != null) {
            codeInput.visibility = View.GONE
            pairButton.visibility = View.GONE
            refreshDevices()
        }
    }

    private fun buildUi() {
        val scroll = ScrollView(this).apply { setBackgroundColor(navy) }
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(28), dp(22), dp(28))
            setBackgroundColor(navy)
        }
        scroll.addView(root)
        setContentView(scroll)
        root.addView(text("TATA LINK", 30f, white, true))
        root.addView(text("ربط الأجهزة بموافقة أصحابها", 16f, muted))
        root.addView(space(18))
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(18), dp(18), dp(18))
            setBackgroundColor(panel)
        }
        root.addView(card, LinearLayout.LayoutParams(-1, -2))
        fun addField(label: String, hint: String, inputType: Int = InputType.TYPE_CLASS_TEXT): EditText {
            card.addView(text(label, 14f, muted, true))
            val edit = EditText(this).apply {
                setTextColor(white); setHintTextColor(Color.GRAY); this.hint = hint
                this.inputType = inputType; textSize = 15f; setSingleLine(true)
                setPadding(dp(10), dp(8), dp(10), dp(8))
                setBackgroundColor(Color.rgb(27, 49, 73))
            }
            card.addView(edit, LinearLayout.LayoutParams(-1, dp(50)))
            card.addView(space(12))
            return edit
        }
        urlInput = addField("رابط السيرفر", "https://tata-link-server-production.up.railway.app")
        urlInput.setText("https://tata-link-server-production.up.railway.app")
        nameInput = addField("اسم هذا الجهاز", "مثال: هاتفي")
        nameInput.setText(android.os.Build.MODEL ?: "Android")
        codeInput = addField("رمز الربط", "أدخل الرمز الذي تملكه",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        pairButton = button("طلب ربط هذا الجهاز") { pairDevice() }
        card.addView(pairButton, matchWidth())
        statusText = text("غير متصل. أدخل رمز الربط واضغط طلب الربط.", 14f, muted)
        card.addView(statusText)
        card.addView(space(12))
        refreshButton = button("تحديث حالة الأجهزة") { refreshDevices() }
        card.addView(refreshButton, matchWidth())
        card.addView(space(12))
        card.addView(text("الاتصال بموافقة الجهاز الآخر", 17f, white, true))
        peerIdInput = addField("معرّف الجهاز الآخر", "انسخ المعرّف من قائمة الأجهزة")
        val requestSessionButton = button("إرسال طلب اتصال") { requestSession() }
        card.addView(requestSessionButton, matchWidth())
        incomingRequestButton = button("فحص طلبات الاتصال الواردة") { checkSessionInbox() }
        card.addView(incomingRequestButton, matchWidth())
        val acceptSessionButton = button("موافقة على طلب الاتصال") { respondSession(true) }
        card.addView(acceptSessionButton, matchWidth())
        val rejectSessionButton = button("رفض طلب الاتصال") { respondSession(false) }
        card.addView(rejectSessionButton, matchWidth())
        val statusSessionButton = button("حالة الجلسة الحالية") { sessionStatus() }
        card.addView(statusSessionButton, matchWidth())
        val endSessionButton = button("إنهاء الجلسة") { endSession() }
        card.addView(endSessionButton, matchWidth())
        sessionText = text("لا توجد جلسة نشطة. لا يبدأ الاتصال إلا بعد موافقة الطرف الآخر.", 14f, muted)
        card.addView(sessionText)
        card.addView(space(14))
        card.addView(text("نقل الملفات بموافقة المستلم (حد أقصى 10 MB)", 17f, white, true))
        card.addView(button("اختيار ملف وإرسال طلب استلام") { chooseFileToSend() }, matchWidth())
        card.addView(button("إرسال الملف بعد موافقة المستلم") { uploadApprovedFile() }, matchWidth())
        card.addView(button("فحص طلبات الملفات الواردة") { checkFileInbox() }, matchWidth())
        card.addView(button("الموافقة على أول ملف وارد") { respondFile(true) }, matchWidth())
        card.addView(button("رفض أول ملف وارد") { respondFile(false) }, matchWidth())
        card.addView(button("تنزيل الملف المقبول") { chooseDestinationForFile() }, matchWidth())
        unpairButton = button("فصل هذا الجهاز وإزالة بياناته") { unpairDevice() }
        card.addView(unpairButton, matchWidth())
        root.addView(space(20))
        root.addView(text("الأجهزة المرتبطة", 20f, white, true))
        devicesText = text("لا توجد بيانات أجهزة بعد.", 14f, muted)
        root.addView(devicesText)
        root.addView(space(20))
        root.addView(text("الخصوصية والأمان", 18f, white, true))
        root.addView(text("يعمل التطبيق فقط عند طلبك. لا يلتقط الشاشة أو الصوت أو الملفات، ولا يستخدم صلاحيات تحكم خفية. لا تشارك رمز الربط أو بيانات الدخول مع أي شخص.", 13f, muted))
    }



    private fun chooseFileToSend() {
        if (prefs.getString("token", null) == null) { showStatus("اربط هذا الجهاز أولاً."); return }
        if (activeRequestId == null) { showStatus("ابدأ جلسة اتصال بموافقة الطرف الآخر أولاً."); return }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply { addCategory(Intent.CATEGORY_OPENABLE); type = "*/*" }
        startActivityForResult(intent, 7001)
    }

    private fun createFileRequest(uri: Uri) {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: return
        val target = peerIdInput.text.toString().trim()
        if (target.isBlank()) { showStatus("أدخل معرّف الجهاز المستلم."); return }
        var fileName = "shared-file"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) fileName = cursor.getString(0) ?: fileName
        }
        val size = contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        if (size < 1 || size > 10L * 1024 * 1024) { showStatus("حجم الملف يجب أن يكون من 1 بايت إلى 10 MB."); return }
        selectedFileUri = uri
        executor.execute {
            try {
                val body = JSONObject().put("targetDeviceId", target).put("name", fileName).put("size", size)
                    .put("mimeType", contentResolver.getType(uri) ?: "application/octet-stream")
                val result = request("POST", "$base/api/files/request", body, token)
                pendingUploadTransferId = result.getString("transferId")
                runOnUiThread { showStatus("تم إرسال طلب استلام الملف. انتظر موافقة الجهاز الآخر ثم اضغط إرسال الملف."); }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر طلب نقل الملف: ${safeMessage(e)}") } }
        }
    }

    private fun uploadApprovedFile() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: return
        val id = pendingUploadTransferId ?: run { showStatus("اختر ملفًا وأرسل طلب استلام أولاً."); return }
        val uri = selectedFileUri ?: return
        executor.execute {
            try {
                val status = request("GET", "$base/api/files/status/$id", null, token).optString("status")
                if (status != "accepted") throw IllegalStateException("لم يوافق المستلم بعد.")
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: throw IllegalStateException("تعذر قراءة الملف.")
                if (bytes.size > 10 * 1024 * 1024) throw IllegalStateException("الملف أكبر من 10 MB.")
                requestBytes("PUT", "$base/api/files/$id", bytes, token)
                pendingUploadTransferId = null
                selectedFileUri = null
                runOnUiThread { showStatus("تم إرسال الملف. يمكن للمستلم تنزيله الآن.") }
            } catch (e: Exception) { runOnUiThread { showStatus("لم يتم الإرسال: ${safeMessage(e)}") } }
        }
    }

    private fun checkFileInbox() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: return
        executor.execute {
            try {
                val items = request("GET", "$base/api/files/inbox", null, token).optJSONArray("files") ?: JSONArray()
                if (items.length() == 0) {
                    runOnUiThread { showStatus("لا توجد طلبات ملفات واردة.") }
                } else {
                    val item = items.getJSONObject(0)
                    incomingTransferId = item.getString("transferId")
                    incomingFileName = item.optString("name", "received-file")
                    val size = item.optLong("size", 0)
                    val from = item.optString("fromDeviceName", "جهاز")
                    runOnUiThread { showStatus("طلب ملف من $from: $incomingFileName (${size} bytes). وافق أو ارفض.") }
                }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر فحص الملفات: ${safeMessage(e)}") } }
        }
    }

    private fun respondFile(accept: Boolean) {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: return
        val id = incomingTransferId ?: run { showStatus("افحص طلبات الملفات أولاً."); return }
        executor.execute {
            try {
                request("POST", "$base/api/files/respond", JSONObject().put("transferId", id).put("accept", accept), token)
                runOnUiThread { showStatus(if (accept) "وافقت على الملف. انتظر إرساله ثم اضغط تنزيل الملف المقبول." else "تم رفض الملف."); }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر الرد على الملف: ${safeMessage(e)}") } }
        }
    }

    private fun chooseDestinationForFile() {
        incomingTransferId ?: run { showStatus("لا يوجد ملف وارد محفوظ."); return }
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE); type = "*/*"
            putExtra(Intent.EXTRA_TITLE, incomingFileName)
        }
        startActivityForResult(intent, 7002)
    }

    private fun downloadApprovedFile(destination: Uri) {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: return
        val id = incomingTransferId ?: return
        executor.execute {
            try {
                val bytes = requestBytes("GET", "$base/api/files/$id", null, token)
                contentResolver.openOutputStream(destination, "w")?.use { it.write(bytes) }
                    ?: throw IllegalStateException("تعذر حفظ الملف في الموقع المختار.")
                incomingTransferId = null
                runOnUiThread { showStatus("تم تنزيل الملف وحفظه في المكان الذي اخترته.") }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر تنزيل الملف: ${safeMessage(e)}") } }
        }
    }

    private fun requestBytes(method: String, endpoint: String, body: ByteArray?, token: String): ByteArray {
        val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = method; connectTimeout = 20000; readTimeout = 30000
            setRequestProperty("Authorization", "Bearer $token")
            if (body != null) { doOutput = true; setRequestProperty("Content-Type", "application/octet-stream") }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body) }
            if (connection.responseCode !in 200..299) {
                val error = connection.errorStream?.bufferedReader()?.use { it.readText() } ?: "HTTP ${connection.responseCode}"
                throw IllegalStateException(error.take(120))
            }
            return connection.inputStream.use { it.readBytes() }
        } finally { connection.disconnect() }
    }

    @Deprecated("Deprecated in Android API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        when (requestCode) {
            7001 -> createFileRequest(uri)
            7002 -> downloadApprovedFile(uri)
        }
    }

    private fun requestSession() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: run { showStatus("اربط هذا الجهاز أولاً."); return }
        val peer = peerIdInput.text.toString().trim()
        if (peer.isBlank()) { showStatus("أدخل معرّف الجهاز الآخر."); return }
        setBusy(true)
        executor.execute {
            try {
                val result = request("POST", "$base/api/session/request", JSONObject().put("targetDeviceId", peer), token)
                activeRequestId = result.getString("requestId")
                runOnUiThread { sessionText.text = "تم إرسال طلب الاتصال. انتظر موافقة الجهاز الآخر."; showStatus("طلب الاتصال قيد الانتظار."); setBusy(false) }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر إرسال الطلب: ${safeMessage(e)}"); setBusy(false) } }
        }
    }

    private fun checkSessionInbox() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: run { showStatus("اربط هذا الجهاز أولاً."); return }
        setBusy(true)
        executor.execute {
            try {
                val result = request("GET", "$base/api/session/inbox", null, token)
                val items = result.optJSONArray("requests") ?: JSONArray()
                if (items.length() == 0) {
                    runOnUiThread { incomingRequestId = null; sessionText.text = "لا توجد طلبات اتصال واردة."; showStatus("لا توجد طلبات جديدة."); setBusy(false) }
                } else {
                    val item = items.getJSONObject(0)
                    incomingRequestId = item.getString("requestId")
                    val name = item.optString("fromDeviceName", "جهاز")
                    runOnUiThread { sessionText.text = "طلب اتصال وارد من: $name. وافق فقط إذا كنت تعرف هذا الجهاز."; showStatus("يوجد طلب ينتظر قرارك."); setBusy(false) }
                }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر فحص الطلبات: ${safeMessage(e)}"); setBusy(false) } }
        }
    }

    private fun respondSession(accept: Boolean) {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: run { showStatus("اربط هذا الجهاز أولاً."); return }
        val id = incomingRequestId ?: run { showStatus("افحص الطلبات الواردة أولاً."); return }
        setBusy(true)
        executor.execute {
            try {
                val result = request("POST", "$base/api/session/respond", JSONObject().put("requestId", id).put("accept", accept), token)
                incomingRequestId = null
                runOnUiThread { sessionText.text = if (accept) "وافقت على الاتصال. الجلسة مفعّلة ويمكنك إنهاؤها في أي وقت." else "تم رفض طلب الاتصال."; showStatus(if (accept) "تمت الموافقة." else "تم الرفض."); setBusy(false) }
                if (accept) sessionStatus()
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر الرد: ${safeMessage(e)}"); setBusy(false) } }
        }
    }

    private fun sessionStatus() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: run { showStatus("اربط هذا الجهاز أولاً."); return }
        executor.execute {
            try {
                val result = request("GET", "$base/api/session/status", null, token)
                val status = result.optString("status", "none")
                val message = when (status) {
                    "active" -> "جلسة اتصال نشطة مع ${result.optString("peerDeviceName", "الجهاز الآخر")} — يمكنك إنهاؤها في أي وقت."
                    "pending" -> "طلب الاتصال ما زال ينتظر الموافقة."
                    else -> "لا توجد جلسة نشطة."
                }
                if (status == "active") activeRequestId = result.optString("requestId")
                runOnUiThread { sessionText.text = message; showStatus("تم تحديث حالة الجلسة.") }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر جلب الحالة: ${safeMessage(e)}") } }
        }
    }

    private fun endSession() {
        val base = normalizedBase() ?: return
        val token = prefs.getString("token", null) ?: run { showStatus("اربط هذا الجهاز أولاً."); return }
        val id = activeRequestId ?: run { showStatus("لا توجد جلسة معروفة لإنهائها."); return }
        executor.execute {
            try {
                request("POST", "$base/api/session/end", JSONObject().put("requestId", id), token)
                activeRequestId = null
                runOnUiThread { sessionText.text = "تم إنهاء الجلسة."; showStatus("تم فصل الاتصال.") }
            } catch (e: Exception) { runOnUiThread { showStatus("تعذر إنهاء الجلسة: ${safeMessage(e)}") } }
        }
    }

    private fun pairDevice() {
        val base = normalizedBase() ?: return
        val code = codeInput.text.toString()
        val name = nameInput.text.toString().ifBlank { "Android" }
        if (code.length < 16) { showStatus("رمز الربط يجب أن يكون 16 حرفًا على الأقل."); return }
        setBusy(true)
        executor.execute {
            try {
                val body = JSONObject().put("pairCode", code).put("deviceName", name)
                val result = request("POST", "$base/api/pair", body, null)
                val token = result.getString("token")
                val id = result.getString("deviceId")
                prefs.edit().putString("base", base).putString("token", token).putString("deviceId", id).apply()
                runOnUiThread {
                    codeInput.text.clear()
                    codeInput.visibility = View.GONE
                    pairButton.visibility = View.GONE
                    showStatus("تم ربط هذا الجهاز بنجاح. يمكنك تحديث قائمة الأجهزة.")
                    setBusy(false)
                }
                refreshDevices()
            } catch (e: Exception) {
                runOnUiThread { showStatus("تعذر الربط: ${safeMessage(e)}"); setBusy(false) }
            }
        }
    }

    private fun refreshDevices() {
        val base = normalizedBase() ?: prefs.getString("base", null) ?: return
        val token = prefs.getString("token", null)
        if (token == null) { showStatus("هذا الجهاز غير مربوط بعد."); return }
        setBusy(true)
        executor.execute {
            try {
                val result = request("GET", "$base/api/devices", null, token)
                val array = result.optJSONArray("devices") ?: JSONArray()
                val lines = buildString {
                    for (i in 0 until array.length()) {
                        val item = array.getJSONObject(i)
                        append("• ").append(item.optString("name", "جهاز"))
                        append(" | ID: ").append(item.optString("id", ""))
                        append(if (item.optBoolean("connected")) " — متصل" else " — غير متصل")
                        append("\n")
                    }
                }.ifBlank { "لا توجد أجهزة مرتبطة." }
                runOnUiThread { devicesText.text = lines; showStatus("تم تحديث الحالة."); setBusy(false) }
            } catch (e: Exception) {
                runOnUiThread { showStatus("تعذر تحديث الحالة: ${safeMessage(e)}"); setBusy(false) }
            }
        }
    }

    private fun unpairDevice() {
        val base = normalizedBase() ?: prefs.getString("base", null) ?: return
        val token = prefs.getString("token", null)
        val id = prefs.getString("deviceId", null)
        if (token == null || id == null) { showStatus("لا يوجد ربط محفوظ لهذا الجهاز."); return }
        setBusy(true)
        executor.execute {
            try {
                request("POST", "$base/api/unpair", JSONObject().put("deviceId", id), token)
                prefs.edit().clear().apply()
                runOnUiThread {
                    codeInput.visibility = View.VISIBLE
                    pairButton.visibility = View.VISIBLE
                    devicesText.text = "تم فصل هذا الجهاز."
                    showStatus("تم إلغاء الربط وحذف بيانات الجلسة من هذا التطبيق.")
                    setBusy(false)
                }
            } catch (e: Exception) {
                runOnUiThread { showStatus("تعذر إلغاء الربط: ${safeMessage(e)}"); setBusy(false) }
            }
        }
    }

    private fun normalizedBase(): String? {
        val raw = urlInput.text.toString().trim().ifBlank { prefs.getString("base", "") ?: "" }.trimEnd('/')
        if (!raw.startsWith("https://")) { showStatus("استخدم رابط HTTPS آمنًا."); return null }
        return raw
    }

    private fun request(method: String, endpoint: String, body: JSONObject?, token: String?): JSONObject {
        val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = method; connectTimeout = 12000; readTimeout = 12000
            setRequestProperty("Accept", "application/json")
            token?.let { setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) { doOutput = true; setRequestProperty("Content-Type", "application/json; charset=utf-8") }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val stream = if (connection.responseCode in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            if (connection.responseCode !in 200..299) {
                val message = try { JSONObject(response).optString("error", "HTTP ${connection.responseCode}") }
                    catch (_: Exception) { "HTTP ${connection.responseCode}" }
                throw IllegalStateException(message)
            }
            // The current server returns a JSON array from /api/devices and objects elsewhere.
            return if (response.trim().startsWith("[")) JSONObject().put("devices", JSONArray(response)) else JSONObject(response)
        } finally { connection.disconnect() }
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label; setTextColor(Color.WHITE); setBackgroundColor(accent); setOnClickListener { action() }
    }
    private fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = value; textSize = size; setTextColor(color); gravity = Gravity.RIGHT
        textDirection = View.TEXT_DIRECTION_RTL
        if (bold) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(5), 0, dp(5))
    }
    private fun space(height: Int) = View(this).apply { layoutParams = LinearLayout.LayoutParams(1, dp(height)) }
    private fun matchWidth() = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun showStatus(message: String) { statusText.text = message }
    private fun setBusy(busy: Boolean) {
        pairButton.isEnabled = !busy; refreshButton.isEnabled = !busy; unpairButton.isEnabled = !busy
    }
    private fun safeMessage(e: Exception) = e.message?.take(120) ?: "خطأ غير معروف"
    override fun onDestroy() { executor.shutdownNow(); super.onDestroy() }
}
