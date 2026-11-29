package com.tatalink.app

import android.app.Activity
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
